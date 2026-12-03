package piconf

import (
	"strings"
)

// configValue is a models.json value (an API key or a header value) after
// pi's rules were applied (pi-coding-agent core/resolve-config-value.js):
// a leading "!" makes the value a shell command; otherwise "$NAME" and
// "${NAME}" read environment variables, "$$" and "$!" are a literal "$" and
// "!", and everything else is literal.
type configValue struct {
	Value string
	// MissingEnv names the first variable that is unset or empty; Value is
	// then empty. pi treats an empty variable as unset.
	MissingEnv string
	// Command reports a "!command" value. brandy does not run it.
	Command bool
}

// resolveConfigValue resolves raw with pi's rules, reading variables through
// lookup. It never runs a command.
func resolveConfigValue(raw string, lookup func(string) (string, bool)) configValue {
	if strings.HasPrefix(raw, "!") {
		return configValue{Command: true}
	}
	var out strings.Builder
	for i := 0; i < len(raw); {
		dollar := strings.IndexByte(raw[i:], '$')
		if dollar < 0 {
			out.WriteString(raw[i:])
			break
		}
		dollar += i
		out.WriteString(raw[i:dollar])
		rest := raw[dollar+1:]
		switch {
		case strings.HasPrefix(rest, "$") || strings.HasPrefix(rest, "!"):
			out.WriteByte(rest[0])
			i = dollar + 2
		case strings.HasPrefix(rest, "{"):
			end := strings.IndexByte(rest[1:], '}')
			if end < 0 {
				out.WriteByte('$')
				i = dollar + 1
				continue
			}
			name := rest[1 : 1+end]
			i = dollar + 1 + end + 2
			if !validEnvName(name) {
				out.WriteString(raw[dollar:i])
				continue
			}
			value, ok := lookup(name)
			if !ok || value == "" {
				return configValue{MissingEnv: name}
			}
			out.WriteString(value)
		default:
			n := envNamePrefix(rest)
			if n == 0 {
				out.WriteByte('$')
				i = dollar + 1
				continue
			}
			name := rest[:n]
			value, ok := lookup(name)
			if !ok || value == "" {
				return configValue{MissingEnv: name}
			}
			out.WriteString(value)
			i = dollar + 1 + n
		}
	}
	return configValue{Value: out.String()}
}

// envNamePrefix returns the length of the [A-Za-z_][A-Za-z0-9_]* prefix of s.
func envNamePrefix(s string) int {
	for i := 0; i < len(s); i++ {
		c := s[i]
		letter := c == '_' || (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z')
		if letter || (i > 0 && c >= '0' && c <= '9') {
			continue
		}
		return i
	}
	return len(s)
}

func validEnvName(name string) bool {
	return name != "" && envNamePrefix(name) == len(name)
}
