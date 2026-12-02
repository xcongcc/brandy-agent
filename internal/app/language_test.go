package app

import (
	"slices"
	"testing"

	"brandy-agent/internal/settings"
)

// stubLanguage replaces the OS language reader with preferred and records
// the tags passed to SetLocale, so tests neither depend on the host's
// languages nor save a locale in the real user data directory.
func stubLanguage(t *testing.T, preferred []string) *[]string {
	t.Helper()
	oldPreferred, oldSet := preferredLanguages, setLocale
	oldCurrent := CurrentLanguage()
	var set []string
	preferredLanguages = func() []string { return slices.Clone(preferred) }
	setLocale = func(tag string) { set = append(set, tag) }
	t.Cleanup(func() {
		preferredLanguages, setLocale = oldPreferred, oldSet
		currentLanguage.Store(oldCurrent)
	})
	return &set
}

func TestSystemLanguage(t *testing.T) {
	for _, tc := range []struct {
		preferred []string
		want      string
	}{
		{[]string{"zh"}, "zh"},
		{[]string{"zh-Hans-CN"}, "zh"},
		{[]string{"zh-CN"}, "zh"},
		{[]string{"zh-SG"}, "zh"},
		{[]string{"zh-TW"}, "zh"},
		{[]string{"zh-HK"}, "zh"},
		{[]string{"zh-Hant-TW"}, "zh"},
		{[]string{"zh_CN.UTF-8"}, "zh"},
		{[]string{"ZH-hans"}, "zh"},
		{[]string{"en-US"}, "en"},
		{[]string{"en-GB", "zh-Hans"}, "en"},
		{[]string{"fr-FR"}, "en"},
		{[]string{"ja"}, "en"},
		{[]string{"fr", "zh-Hans"}, "zh"},
		{[]string{"ja", "en-US", "zh"}, "en"},
		{[]string{"fr", "de"}, "en"},
		{[]string{}, "en"},
		{nil, "en"},
	} {
		if got := SystemLanguage(tc.preferred); got != tc.want {
			t.Errorf("SystemLanguage(%q) = %q, want %q", tc.preferred, got, tc.want)
		}
	}
}

func TestEffectiveLanguageExplicitChoiceWins(t *testing.T) {
	read := func() []string {
		t.Fatal("an explicit choice must not read the OS languages")
		return nil
	}
	if got := EffectiveLanguage(settings.LanguageEnglish, read); got != "en" {
		t.Fatalf("en resolved to %q", got)
	}
	if got := EffectiveLanguage(settings.LanguageChinese, read); got != "zh" {
		t.Fatalf("zh resolved to %q", got)
	}
	os := func() []string { return []string{"zh-Hant-TW", "en"} }
	if got := EffectiveLanguage(settings.LanguageSystem, os); got != "zh" {
		t.Fatalf("system on a Traditional Chinese OS resolved to %q", got)
	}
}

func TestApplyLanguage(t *testing.T) {
	for _, tc := range []struct {
		setting   settings.Language
		preferred []string
		want, tag string
	}{
		{settings.LanguageSystem, []string{"zh-Hant-TW"}, "zh", "zh-Hans"},
		{settings.LanguageSystem, []string{"fr-FR", "de"}, "en", "en"},
		{settings.LanguageSystem, nil, "en", "en"},
		{settings.LanguageEnglish, []string{"zh-Hans-CN"}, "en", "en"},
		{settings.LanguageChinese, []string{"en-US"}, "zh", "zh-Hans"},
	} {
		set := stubLanguage(t, tc.preferred)
		if got := ApplyLanguage(tc.setting); got != tc.want {
			t.Fatalf("ApplyLanguage(%q) with %q = %q, want %q", tc.setting, tc.preferred, got, tc.want)
		}
		if !slices.Equal(*set, []string{tc.tag}) {
			t.Fatalf("SetLocale calls = %q, want [%q]", *set, tc.tag)
		}
		if got := CurrentLanguage(); got != tc.want {
			t.Fatalf("CurrentLanguage = %q, want %q", got, tc.want)
		}
	}
}
