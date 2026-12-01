package settings

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image/png"
	"strings"
)

const (
	companionAvatarPrefix = "data:image/png;base64,"
	maxCompanionAvatarURL = 96 << 10
	maxCompanionAvatarDim = 128
)

// UnmarshalJSON discards invalid avatars without losing the persona or settings.
func (c *Companion) UnmarshalJSON(data []byte) error {
	type companionFields Companion
	wire := struct {
		*companionFields
		Avatar json.RawMessage `json:"avatar"`
	}{companionFields: (*companionFields)(c)}
	if err := json.Unmarshal(data, &wire); err != nil {
		return err
	}
	if wire.Avatar != nil {
		c.Avatar = ""
		var avatar string
		if json.Unmarshal(wire.Avatar, &avatar) == nil && validateCompanionAvatar(avatar) == nil {
			c.Avatar = avatar
		}
	}
	return nil
}

func validateCompanionAvatar(avatar string) error {
	if avatar == "" {
		return nil
	}
	if len(avatar) > maxCompanionAvatarURL {
		return fmt.Errorf("companion avatar must be at most %d KiB", maxCompanionAvatarURL>>10)
	}
	payload, ok := strings.CutPrefix(avatar, companionAvatarPrefix)
	if !ok || strings.ContainsAny(payload, "\r\n") {
		return errors.New("companion avatar must be a base64 PNG data URL")
	}
	data, err := base64.StdEncoding.Strict().DecodeString(payload)
	if err != nil {
		return errors.New("companion avatar contains invalid base64")
	}
	cfg, err := png.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return errors.New("companion avatar is not a valid PNG")
	}
	if cfg.Width > maxCompanionAvatarDim || cfg.Height > maxCompanionAvatarDim {
		return fmt.Errorf("companion avatar must be at most %d × %d pixels", maxCompanionAvatarDim, maxCompanionAvatarDim)
	}
	r := bytes.NewReader(data)
	if _, err := png.Decode(r); err != nil || r.Len() != 0 {
		return errors.New("companion avatar is not a valid PNG")
	}
	return nil
}
