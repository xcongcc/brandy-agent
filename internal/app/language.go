package app

import (
	"strings"
	"sync/atomic"

	"github.com/egoist/mygo"

	"brandy-agent/internal/settings"
)

// Test seams: the real functions read the host's languages and save the
// chosen tag in the user data directory.
var (
	preferredLanguages = mygo.App.PreferredLanguages
	setLocale          = mygo.App.SetLocale
)

// currentLanguage is the language ApplyLanguage last applied, "en" or "zh".
var currentLanguage atomic.Value

// SystemLanguage resolves the operating system's preferred languages, most
// preferred first, to the interface language: the first tag brandy has a
// translation for decides. Every Chinese tag, Traditional included, gives
// "zh" (brandy has Simplified Chinese only); English gives "en"; a list with
// neither gives "en". Region and time zone are never consulted.
func SystemLanguage(preferred []string) string {
	for _, tag := range preferred {
		switch primarySubtag(tag) {
		case "zh":
			return "zh"
		case "en":
			return "en"
		}
	}
	return "en"
}

// primarySubtag returns the lowercased language subtag of a BCP 47 tag or a
// POSIX locale name such as "zh_CN.UTF-8".
func primarySubtag(tag string) string {
	tag = strings.TrimSpace(tag)
	if i := strings.IndexAny(tag, "-_.@"); i >= 0 {
		tag = tag[:i]
	}
	return strings.ToLower(tag)
}

// EffectiveLanguage resolves a language preference to "en" or "zh". An
// explicit choice wins without reading the operating system's languages.
func EffectiveLanguage(setting settings.Language, preferred func() []string) string {
	switch setting {
	case settings.LanguageChinese:
		return "zh"
	case settings.LanguageEnglish:
		return "en"
	}
	return SystemLanguage(preferred())
}

// ApplyLanguage resolves the preference, sets the native shell language (the
// updater window and the page's mygo-runtime locale follow it), and returns
// the effective language. The tag is always explicit, so a Traditional
// Chinese system shows the same Simplified Chinese in the shell and the page.
func ApplyLanguage(setting settings.Language) string {
	lang := EffectiveLanguage(setting, preferredLanguages)
	if lang == "zh" {
		setLocale("zh-Hans")
	} else {
		setLocale("en")
	}
	currentLanguage.Store(lang)
	return lang
}

// CurrentLanguage returns the language ApplyLanguage last applied, or "en"
// before the first call.
func CurrentLanguage() string {
	if lang, ok := currentLanguage.Load().(string); ok {
		return lang
	}
	return "en"
}
