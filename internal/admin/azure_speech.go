package admin

import (
	"bytes"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

type azureVoice struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	VoiceName   string `json:"voiceName"`
	Language    string `json:"language"`
	Gender      string `json:"gender"`
	Style       string `json:"style"`
	Rate        string `json:"rate"`
	Pitch       string `json:"pitch"`
	SampleText  string `json:"sampleText"`
	Description string `json:"description"`
	Enabled     bool   `json:"enabled"`
}

type azureCatalogVoice struct {
	VoiceName string   `json:"ShortName"`
	Locale    string   `json:"Locale"`
	Styles    []string `json:"StyleList"`
}

var speechRegion = regexp.MustCompile(`^[a-z0-9-]{1,40}$`)
var speechVoiceName = regexp.MustCompile(`^[a-zA-Z0-9:_.-]{1,128}$`)
var speechLanguage = regexp.MustCompile(`^[a-zA-Z0-9-]{2,16}$`)
var speechStyle = regexp.MustCompile(`^[a-zA-Z0-9_-]{0,100}$`)
var speechPercent = regexp.MustCompile(`^[+-]?\d+(\.\d+)?%$`)

func (a API) azureSpeech(w http.ResponseWriter, r *http.Request, db *sql.DB, path string) {
	ctx, cancel := context.WithTimeout(r.Context(), 25*time.Second)
	defer cancel()
	switch path {
	case "speech/config":
		a.azureSpeechConfig(w, r.WithContext(ctx), db)
	case "speech/voices":
		azureVoiceSettings(w, r.WithContext(ctx), db)
	case "speech/catalog", "speech/preview":
		preview := path == "speech/preview"
		if preview != (r.Method == http.MethodPost) {
			w.WriteHeader(405)
			return
		}
		endpoint, key, err := a.azureSpeechCredentials(ctx, db)
		if err != nil {
			http.Error(w, "Azure 语音配置不可用，请检查区域与密钥", 409)
			return
		}
		if preview {
			var in struct {
				Voice azureVoice `json:"voice"`
				Text  string     `json:"text"`
			}
			if json.NewDecoder(r.Body).Decode(&in) != nil || !normalizeAzureVoice(&in.Voice) {
				http.Error(w, "请检查音色、语言、风格、语速和音高", 400)
				return
			}
			in.Text = strings.TrimSpace(in.Text)
			if in.Text == "" {
				in.Text = in.Voice.SampleText
			}
			if in.Text == "" || utf8.RuneCountInString(in.Text) > 200 {
				http.Error(w, "试听文本须为 1 至 200 字", 400)
				return
			}
			body, err := azureSpeechRequest(ctx, endpoint, key, voiceSSML(in.Voice, in.Text))
			if err != nil {
				http.Error(w, err.Error(), 502)
				return
			}
			respond(w, struct {
				Audio []byte `json:"audio"`
			}{body})
			return
		}
		body, err := azureSpeechRequest(ctx, endpoint+"/voices/list", key, "")
		if err != nil {
			http.Error(w, err.Error(), 502)
			return
		}
		var catalog []azureCatalogVoice
		if json.Unmarshal(body, &catalog) != nil || catalog == nil {
			http.Error(w, "Azure 音色目录格式异常", 502)
			return
		}
		respond(w, catalog)
	}
}

func (a API) azureSpeechConfig(w http.ResponseWriter, r *http.Request, db *sql.DB) {
	ctx := r.Context()
	var region string
	var encrypted []byte
	err := db.QueryRowContext(ctx, "SELECT region,api_key FROM azure_speech_config WHERE singleton").Scan(&region, &encrypted)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		w.WriteHeader(503)
		return
	}
	if r.Method == http.MethodGet {
		respond(w, map[string]any{"region": region, "hasKey": len(encrypted) > 0})
		return
	}
	var in struct{ Region, Key string }
	if json.NewDecoder(r.Body).Decode(&in) != nil {
		w.WriteHeader(400)
		return
	}
	in.Region = strings.ToLower(strings.TrimSpace(in.Region))
	in.Key = strings.TrimSpace(in.Key)
	if !speechRegion.MatchString(in.Region) || len(in.Key) > 512 || strings.ContainsAny(in.Key, "\r\n") {
		http.Error(w, "请检查 Azure 区域和密钥", 400)
		return
	}
	if in.Key == "" {
		if region != in.Region || len(encrypted) == 0 {
			http.Error(w, "首次设置或更换区域时需要填写密钥", 400)
			return
		}
		respond(w, map[string]any{"region": region, "hasKey": true})
		return
	}
	gcm := a.modelCipher()
	nonce := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		w.WriteHeader(500)
		return
	}
	sealed := gcm.Seal(nonce, nonce, []byte(in.Key), []byte("azure-speech:"+in.Region))
	_, err = db.ExecContext(ctx, `INSERT INTO azure_speech_config VALUES(true,$1,$2)
		ON CONFLICT(singleton) DO UPDATE SET region=excluded.region,api_key=excluded.api_key`, in.Region, sealed)
	if err != nil {
		w.WriteHeader(503)
		return
	}
	respond(w, map[string]any{"region": in.Region, "hasKey": true})
}

func (a API) azureSpeechCredentials(ctx context.Context, db *sql.DB) (endpoint, key string, err error) {
	var region string
	var encrypted []byte
	err = db.QueryRowContext(ctx, "SELECT region,api_key FROM azure_speech_config WHERE singleton").Scan(&region, &encrypted)
	if err != nil {
		return "", "", err
	}
	gcm := a.modelCipher()
	n := gcm.NonceSize()
	if !speechRegion.MatchString(region) || len(encrypted) <= n {
		return "", "", errors.New("invalid speech configuration")
	}
	raw, err := gcm.Open(nil, encrypted[:n], encrypted[n:], []byte("azure-speech:"+region))
	return "https://" + region + ".tts.speech.microsoft.com/cognitiveservices", string(raw), err
}

func normalizeAzureVoice(v *azureVoice) bool {
	v.Name = strings.TrimSpace(v.Name)
	v.VoiceName = strings.TrimSpace(v.VoiceName)
	v.Language = strings.TrimSpace(v.Language)
	v.Style = strings.TrimSpace(v.Style)
	v.Rate = strings.TrimSpace(v.Rate)
	v.Pitch = strings.TrimSpace(v.Pitch)
	for _, value := range []*string{&v.Rate, &v.Pitch} {
		if *value == "" {
			*value = "0%"
		}
		if len(*value) > 8 || !speechPercent.MatchString(*value) {
			return false
		}
	}
	return v.Name != "" && utf8.RuneCountInString(v.Name) <= 64 && speechVoiceName.MatchString(v.VoiceName) &&
		speechLanguage.MatchString(v.Language) && speechStyle.MatchString(v.Style) &&
		utf8.RuneCountInString(v.SampleText) <= 200 && utf8.RuneCountInString(v.Description) <= 500
}

func azureVoiceSettings(w http.ResponseWriter, r *http.Request, db *sql.DB) {
	ctx := r.Context()
	if r.Method == http.MethodGet {
		rows, err := db.QueryContext(ctx, "SELECT voice FROM azure_speech_voices ORDER BY voice->>'name',id")
		if err != nil {
			w.WriteHeader(503)
			return
		}
		defer rows.Close()
		voices := []azureVoice{}
		for rows.Next() {
			var data []byte
			var voice azureVoice
			if rows.Scan(&data) != nil || json.Unmarshal(data, &voice) != nil {
				w.WriteHeader(503)
				return
			}
			voices = append(voices, voice)
		}
		if rows.Err() != nil {
			w.WriteHeader(503)
			return
		}
		respond(w, voices)
		return
	}
	var v azureVoice
	if json.NewDecoder(r.Body).Decode(&v) != nil || !normalizeAzureVoice(&v) {
		http.Error(w, "请检查音色名称、语言、风格、语速、音高和试听文本", 400)
		return
	}
	query := "UPDATE azure_speech_voices SET voice=$2::jsonb WHERE id=$1 RETURNING id"
	if v.ID == "" {
		v.ID = secret()
		query = "INSERT INTO azure_speech_voices VALUES($1,$2::jsonb) RETURNING id"
	}
	data, _ := json.Marshal(v)
	err := db.QueryRowContext(ctx, query, v.ID, string(data)).Scan(&v.ID)
	if errors.Is(err, sql.ErrNoRows) {
		w.WriteHeader(404)
	} else if err != nil {
		w.WriteHeader(503)
	} else {
		respond(w, v)
	}
}

func azureSpeechRequest(ctx context.Context, endpoint, key, ssml string) ([]byte, error) {
	method := http.MethodGet
	if ssml != "" {
		method = http.MethodPost
		endpoint += "/v1"
	}
	req, err := http.NewRequestWithContext(ctx, method, endpoint, strings.NewReader(ssml))
	if err != nil {
		return nil, errors.New("无法建立 Azure 语音请求")
	}
	req.Header.Set("Ocp-Apim-Subscription-Key", key)
	if ssml != "" {
		req.Header.Set("Content-Type", "application/ssml+xml")
		req.Header.Set("X-Microsoft-OutputFormat", "audio-24khz-48kbitrate-mono-mp3")
	}
	client := http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(req)
	if err != nil {
		return nil, errors.New("无法连接 Azure 语音服务")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("Azure 语音请求失败（HTTP %d）", resp.StatusCode)
	}
	const limit = 4 << 20
	body, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil || len(body) == 0 || len(body) > limit {
		return nil, errors.New("Azure 语音响应为空或过大")
	}
	return body, nil
}

func voiceSSML(v azureVoice, text string) string {
	var escaped bytes.Buffer
	_ = xml.EscapeText(&escaped, []byte(text))
	content := escaped.String()
	if v.Rate != "0%" || v.Pitch != "0%" {
		content = fmt.Sprintf(`<prosody rate="%s" pitch="%s">%s</prosody>`, v.Rate, v.Pitch, content)
	}
	if v.Style != "" {
		content = fmt.Sprintf(`<mstts:express-as style="%s">%s</mstts:express-as>`, v.Style, content)
	}
	return fmt.Sprintf(`<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="https://www.w3.org/2001/mstts" xml:lang="%s"><voice name="%s">%s</voice></speak>`,
		v.Language, v.VoiceName, content)
}
