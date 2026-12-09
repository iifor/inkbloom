package multiplayer

import (
	"encoding/json"
	"inkbloom/internal/conversation"
)

// BindAI is called only after the managed profile claim and invitation verify.
func (s *Server) BindAI(code, name string, token [32]byte, profile, party string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.lobby
	if code != "" {
		r = s.rooms[code]
	}
	if s.closing || r == nil {
		return false
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, p := range r.peers {
		if p.playerToken == token && p.playerName == name && p.ctx.Err() == nil {
			p.aiProfile = profile
			p.aiParty = party
			return true
		}
	}
	return false
}

// Positions come from the live simulation, not AI-generated observations.
func (s *Server) AIPlayers(code, world string) map[string]conversation.Actor {
	out := map[string]conversation.Actor{}
	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.lobby
	if code != "" {
		r = s.rooms[code]
	}
	if s.closing || r == nil || r.id != world {
		return out
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	raw, err := r.game.call("aiPositions")
	if err != nil {
		return out
	}
	var positions []struct {
		ID    int
		P     *[3]float64
		Scene json.RawMessage
		Alive bool
	}
	if json.Unmarshal([]byte(raw), &positions) != nil {
		return out
	}
	for _, pos := range positions {
		p := r.peers[pos.ID]
		if p == nil || p.ctx.Err() != nil || p.aiProfile == "" || p.aiParty == "" || pos.P == nil || len(pos.Scene) == 0 {
			continue
		}
		out[p.aiProfile] = conversation.Actor{ID: p.aiProfile, Name: p.playerName, Party: p.aiParty, Peer: pos.ID, Position: *pos.P, Scene: string(pos.Scene), Alive: pos.Alive}
	}
	return out
}
