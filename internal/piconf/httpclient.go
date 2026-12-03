package piconf

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"golang.org/x/net/http/httpproxy"
)

// Network limits of the model-list request (ADR-028).
const (
	listDialTimeout   = 10 * time.Second
	listTLSTimeout    = 10 * time.Second
	listHeaderTimeout = 15 * time.Second
	listMaxRedirects  = 3
)

// errRedirect refuses a redirect that leaves the request's origin, carries
// user info, or exceeds listMaxRedirects. Go would forward custom headers such
// as x-api-key to the new address.
var errRedirect = errors.New("redirect refused")

// listClient builds the client for one ListModels call. Tests replace it.
var listClient = newListClient

// newListClient returns a client that reaches providers the way pi does:
// pi's proxy settings, Go's system roots plus NODE_EXTRA_CA_CERTS, and
// same-origin redirects only.
func newListClient(agentDir string, lookup func(string) (string, bool)) *http.Client {
	dialer := &net.Dialer{Timeout: listDialTimeout}
	transport := &http.Transport{
		Proxy:                 listProxy(agentDir, lookup),
		DialContext:           dialer.DialContext,
		TLSHandshakeTimeout:   listTLSTimeout,
		ResponseHeaderTimeout: listHeaderTimeout,
		ForceAttemptHTTP2:     true,
		TLSClientConfig:       &tls.Config{MinVersion: tls.VersionTLS12, RootCAs: listRoots(lookup)},
	}
	return &http.Client{Transport: transport, CheckRedirect: checkListRedirect}
}

// checkListRedirect follows at most listMaxRedirects redirects within the
// first request's origin. A scheme change is a different origin, so an
// https to http downgrade is refused too.
func checkListRedirect(req *http.Request, via []*http.Request) error {
	if len(via) >= listMaxRedirects || req.URL.User != nil || urlOrigin(req.URL) != urlOrigin(via[0].URL) {
		return errRedirect
	}
	return nil
}

// urlOrigin is the one origin rule of the model-list request, used for the
// stored-key rule and for redirects: the lowercased scheme and hostname and
// the port, with 443 and 80 filled in for https and http. Nothing else is
// normalised, so "host." and an IDN in another form are other origins.
func urlOrigin(u *url.URL) string {
	scheme := strings.ToLower(u.Scheme)
	port := u.Port()
	if port == "" {
		switch scheme {
		case "https":
			port = "443"
		case "http":
			port = "80"
		}
	}
	return scheme + "://" + net.JoinHostPort(strings.ToLower(u.Hostname()), port)
}

// listProxy chooses the proxy as pi does (pi-coding-agent
// core/http-dispatcher.js with undici's EnvHttpProxyAgent): pi fills an unset
// HTTP_PROXY and HTTPS_PROXY from settings.json "httpProxy"; undici then reads
// http_proxy before HTTP_PROXY and https_proxy before HTTPS_PROXY, falls back
// to the http proxy for https, and honours no_proxy or NO_PROXY. A set but
// empty variable counts as set, as with JavaScript's "??". Unlike undici, Go
// never proxies localhost or a loopback address.
func listProxy(agentDir string, lookup func(string) (string, bool)) func(*http.Request) (*url.URL, error) {
	var setting string
	if agentDir != "" {
		if root, err := readObject(filepath.Join(agentDir, "settings.json")); err == nil {
			setting = strings.TrimSpace(stringValue(root["httpProxy"]))
		}
	}
	upper := func(name string) (string, bool) {
		if value, ok := lookup(name); ok {
			return value, true
		}
		if setting != "" {
			return setting, true
		}
		return "", false
	}
	first := func(lower string, upperName string) string {
		if value, ok := lookup(lower); ok {
			return value
		}
		value, _ := upper(upperName)
		return value
	}
	cfg := httpproxy.Config{
		HTTPProxy:  first("http_proxy", "HTTP_PROXY"),
		HTTPSProxy: first("https_proxy", "HTTPS_PROXY"),
	}
	if cfg.HTTPSProxy == "" {
		cfg.HTTPSProxy = cfg.HTTPProxy
	}
	if value, ok := lookup("no_proxy"); ok {
		cfg.NoProxy = value
	} else {
		cfg.NoProxy, _ = lookup("NO_PROXY")
	}
	proxy := cfg.ProxyFunc()
	return func(req *http.Request) (*url.URL, error) { return proxy(req.URL) }
}

// listRoots returns nil (Go's system roots) unless NODE_EXTRA_CA_CERTS names
// a PEM file, which Node, and so pi, trusts in addition to the system roots.
// An unreadable file is skipped, as Node skips it.
func listRoots(lookup func(string) (string, bool)) *x509.CertPool {
	path, ok := lookup("NODE_EXTRA_CA_CERTS")
	if !ok || path == "" {
		return nil
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	pool, err := x509.SystemCertPool()
	if err != nil {
		pool = x509.NewCertPool()
	}
	if !pool.AppendCertsFromPEM(data) {
		return nil
	}
	return pool
}
