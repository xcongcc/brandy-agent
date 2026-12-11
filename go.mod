module brandy-agent

go 1.27.4

require (
	github.com/charmbracelet/x/conpty v0.2.0
	github.com/creack/pty v1.1.24
	github.com/egoist/mygo v0.11.1
	github.com/tailscale/hujson v0.0.0-20250605163823-992244df8c5a
	go.yaml.in/yaml/v3 v3.0.6
	golang.org/x/net v0.63.0
	golang.org/x/sys v0.50.0
	golang.org/x/text v0.44.0
)

require (
	github.com/ProtonMail/go-crypto v1.5.2 // indirect
	github.com/cloudflare/circl v1.6.5 // indirect
	github.com/ebitengine/purego v0.11.3 // indirect
	github.com/klauspost/compress v1.20.5 // indirect
	github.com/ulikunitz/xz v0.5.18 // indirect
	go.digitalxero.dev/rpm v0.3.4 // indirect
	golang.org/x/crypto v0.59.0 // indirect
)

tool github.com/egoist/mygo/cmd/mygo

ignore (
	./node_modules
	// npm packages installed for the real pi contract tests.
	./scripts/pi-contract
)
