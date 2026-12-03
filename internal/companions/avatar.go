package companions

import (
	"bytes"
	"encoding/base64"
	"errors"
	"fmt"
	"image/png"
	"strings"
)

const (
	avatarPrefix = "data:image/png;base64,"
	maxAvatarURL = 96 << 10
	maxAvatarDim = 128
)

// ValidAvatar checks a companion avatar: empty, or a base64 PNG data URL of
// at most 96 KiB and 128 × 128 pixels.
func ValidAvatar(avatar string) error {
	if avatar == "" {
		return nil
	}
	if len(avatar) > maxAvatarURL {
		return fmt.Errorf("companion avatar must be at most %d KiB", maxAvatarURL>>10)
	}
	payload, ok := strings.CutPrefix(avatar, avatarPrefix)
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
	if cfg.Width > maxAvatarDim || cfg.Height > maxAvatarDim {
		return fmt.Errorf("companion avatar must be at most %d × %d pixels", maxAvatarDim, maxAvatarDim)
	}
	r := bytes.NewReader(data)
	if _, err := png.Decode(r); err != nil || r.Len() != 0 {
		return errors.New("companion avatar is not a valid PNG")
	}
	return nil
}
