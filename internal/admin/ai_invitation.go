package admin

import (
	"crypto/hmac"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strings"
	"time"
)

type aiInvitation struct {
	Profile string `json:"profile"`
	World   string `json:"world"`
	Party   string `json:"party"`
	Expires int64  `json:"expires"`
}

func (a API) signInvitation(data string) []byte {
	key := a.ModelEncryptionKey
	if key == "" {
		key = a.Password
	}
	m := hmac.New(sha256.New, []byte("ai-invitation:"+key))
	m.Write([]byte(data))
	return m.Sum(nil)
}
func (a API) invitation(raw, profile, world string) (string, bool) {
	if a.ModelEncryptionKey == "" && a.Password == "" {
		return "", false
	}
	parts := strings.Split(raw, ".")
	if len(parts) != 2 {
		return "", false
	}
	sig, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil || !hmac.Equal(sig, a.signInvitation(parts[0])) {
		return "", false
	}
	data, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return "", false
	}
	var grant aiInvitation
	if json.Unmarshal(data, &grant) != nil || grant.Profile != profile || grant.World != world || grant.Party == "" || grant.Expires < time.Now().Unix() {
		return "", false
	}
	return grant.Party, true
}
func (a *playerAPI) invite(w http.ResponseWriter, r *http.Request, db *sql.DB) {
	if a.admin.ModelEncryptionKey == "" && a.admin.Password == "" {
		http.Error(w, "邀请服务尚未配置", 503)
		return
	}
	var in struct {
		Token    string   `json:"token"`
		Name     string   `json:"name"`
		Room     string   `json:"room"`
		Profiles []string `json:"profiles"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&in) != nil || !aiPlayerToken.MatchString(in.Token) || len(in.Name) > 128 || len(in.Profiles) < 1 || len(in.Profiles) > 4 || in.Room != "" && !aiRoomCode.MatchString(in.Room) {
		http.Error(w, "邀请参数无效", 400)
		return
	}
	if a.admin.Live == nil || a.admin.Live() == nil {
		http.Error(w, "联机服务暂不可用", 503)
		return
	}
	token := sha256.Sum256([]byte(in.Token))
	world := a.admin.Live().PlayerWorld(in.Room, in.Name, token)
	if world == "" {
		http.Error(w, "请先进入当前世界再邀请伙伴", 403)
		return
	}
	group := sha256.Sum256(append([]byte(world+":"), token[:]...))
	party := hex.EncodeToString(group[:])
	out := map[string]string{}
	for _, id := range in.Profiles {
		if !aiProfileID.MatchString(id) {
			http.Error(w, "AI 玩家不存在", 400)
			return
		}
		var enabled bool
		if db.QueryRowContext(r.Context(), `SELECT enabled FROM ai_player_profiles WHERE id=$1`, id).Scan(&enabled) != nil || !enabled {
			http.Error(w, "AI 玩家不存在或已停用", 404)
			return
		}
		data, _ := json.Marshal(aiInvitation{id, world, party, time.Now().Add(24 * time.Hour).Unix()})
		body := base64.RawURLEncoding.EncodeToString(data)
		out[id] = body + "." + base64.RawURLEncoding.EncodeToString(a.admin.signInvitation(body))
	}
	respond(w, out)
}
