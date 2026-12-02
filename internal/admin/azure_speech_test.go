package admin

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAzureSpeechPreview(t *testing.T) {
	voice := azureVoice{Name: "测试", VoiceName: "zh-CN-XiaoxiaoNeural", Language: "zh-CN", Style: "cheerful", Rate: "+12%"}
	if !normalizeAzureVoice(&voice) {
		t.Fatal("valid voice was rejected")
	}
	ssml := voiceSSML(voice, "你好 <绘卷> & 色彩")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		encoded, _ := io.ReadAll(r.Body)
		if r.Method != "POST" || r.URL.Path != "/cognitiveservices/v1" || r.Header.Get("Ocp-Apim-Subscription-Key") != "test-key" ||
			r.Header.Get("X-Microsoft-OutputFormat") != "audio-24khz-48kbitrate-mono-mp3" {
			t.Error("incorrect Azure synthesis request")
		}
		if !strings.Contains(string(encoded), "你好 &lt;绘卷&gt; &amp; 色彩") ||
			!strings.Contains(string(encoded), `<mstts:express-as style="cheerful"><prosody rate="+12%" pitch="0%">`) {
			t.Error("voice parameters or escaped text missing from SSML")
		}
		_, _ = io.WriteString(w, "mock-mp3")
	}))
	defer server.Close()
	audio, err := azureSpeechRequest(context.Background(), server.URL+"/cognitiveservices", "test-key", ssml)
	if err != nil || string(audio) != "mock-mp3" {
		t.Fatal("preview audio unavailable", err)
	}
}
