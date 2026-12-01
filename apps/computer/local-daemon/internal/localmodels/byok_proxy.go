package localmodels

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
	"time"
)

// piAPIForByokProtocol maps a BYOK wire protocol to Pi's native provider API.
func piAPIForByokProtocol(protocol string) string {
	switch protocol {
	case "openai-responses":
		return "openai-responses"
	case "anthropic":
		return "anthropic-messages"
	default:
		return "openai-completions"
	}
}

// DirectPiByokTarget determines whether Pi can call creds directly without an
// intermediate path-rewriting proxy. Standard OpenAI and Anthropic paths map
// directly; non-standard custom endpoints (for example a custom chat path or
// an Anthropic endpoint without /v1 before /messages) return direct=false.
func DirectPiByokTarget(creds ByokCredentials) (baseURL, api string, direct bool) {
	api = piAPIForByokProtocol(creds.Protocol)
	switch creds.Protocol {
	case "openai-chat":
		if creds.Endpoint == "/chat/completions" {
			return creds.BaseURL + creds.Path, api, true
		}
	case "openai-responses":
		if creds.Endpoint == "/responses" {
			return creds.BaseURL + creds.Path, api, true
		}
	case "anthropic":
		// Pi's Anthropic SDK appends /v1/messages to baseUrl.
		if creds.Endpoint == "/messages" {
			prefix := creds.BaseURL + creds.Path
			if trimmed, ok := strings.CutSuffix(prefix, "/v1"); ok {
				if parsed, err := url.Parse(trimmed); err == nil && parsed.Host != "" {
					return trimmed, api, true
				}
			}
		}
	}
	return "", api, false
}

// byokPathProxy is a minimal in-process loopback reverse proxy started only
// when a BYOK user specifies a non-standard custom endpoint path that Pi's
// native SDK path conventions cannot express directly.
type byokPathProxy struct {
	addr   string
	creds  ByokCredentials
	server *http.Server
}

func startByokPathProxy(creds ByokCredentials, transport http.RoundTripper) (*byokPathProxy, error) {
	reqURL, err := url.Parse(creds.RequestURL())
	if err != nil || reqURL.Scheme == "" || reqURL.Host == "" {
		return nil, &ModelSourceError{Code: "BYOK_INVALID_CONFIG", Message: "Endpoint URL format is invalid."}
	}
	modelsURL, err := url.Parse(creds.ModelsURL())
	if err != nil || modelsURL.Scheme == "" || modelsURL.Host == "" {
		return nil, &ModelSourceError{Code: "BYOK_INVALID_CONFIG", Message: "Endpoint URL format is invalid."}
	}
	_, private, err := ValidateByokURL(creds.BaseURL)
	if err != nil {
		return nil, err
	}
	if transport == nil {
		t := http.DefaultTransport.(*http.Transport).Clone()
		if private {
			t.Proxy = nil
		}
		t.DialContext = byokDialContext(strings.EqualFold(reqURL.Scheme, "http"))
		transport = t
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return nil, &ModelSourceError{
			Code:      "BYOK_GATEWAY_FAILED",
			Message:   "Could not bind a local loopback port for the custom BYOK endpoint.",
			Retryable: true,
		}
	}
	targetBase := &url.URL{Scheme: reqURL.Scheme, Host: reqURL.Host}
	proxy := &httputil.ReverseProxy{
		Transport:     transport,
		FlushInterval: -1,
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(targetBase)
			pr.Out.Host = targetBase.Host
			switch pr.In.URL.Path {
			case "/v1/models", "/models":
				pr.Out.URL.Path = modelsURL.Path
				pr.Out.URL.RawPath = modelsURL.RawPath
			case "/v1/messages/count_tokens", "/messages/count_tokens":
				pr.Out.URL.Path = reqURL.Path + "/count_tokens"
				pr.Out.URL.RawPath = ""
			default:
				pr.Out.URL.Path = reqURL.Path
				pr.Out.URL.RawPath = reqURL.RawPath
			}
		},
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/health", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})
	allowedPaths := []string{
		"/v1/models", "/models",
		"/v1/chat/completions", "/chat/completions",
		"/v1/responses", "/responses",
		"/v1/messages", "/messages",
		"/v1/messages/count_tokens", "/messages/count_tokens",
	}
	for _, p := range allowedPaths {
		mux.Handle(p, proxy)
	}

	server := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 30 * time.Second,
	}
	go func() {
		_ = server.Serve(listener)
	}()
	return &byokPathProxy{
		addr:   listener.Addr().String(),
		creds:  creds,
		server: server,
	}, nil
}

// GatewayURL returns the loopback root URL of the proxy (without path).
func (p *byokPathProxy) GatewayURL() string {
	if p == nil {
		return ""
	}
	return fmt.Sprintf("http://%s", p.addr)
}

// PiBaseURL returns the baseUrl Pi should configure in models.json to reach
// this proxy for protocol.
func (p *byokPathProxy) PiBaseURL(protocol string) string {
	if p == nil {
		return ""
	}
	if protocol == "anthropic" {
		return p.GatewayURL()
	}
	return p.GatewayURL() + "/v1"
}

// Matches reports whether this proxy serves the exact same BYOK target.
func (p *byokPathProxy) Matches(creds ByokCredentials) bool {
	if p == nil {
		return false
	}
	return p.creds.Protocol == creds.Protocol &&
		p.creds.BaseURL == creds.BaseURL &&
		p.creds.Path == creds.Path &&
		p.creds.Endpoint == creds.Endpoint
}

// Close shuts down the loopback proxy server, force-closing lingering
// streaming connections if graceful shutdown exceeds its deadline.
func (p *byokPathProxy) Close() {
	if p == nil || p.server == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := p.server.Shutdown(ctx); err != nil {
		_ = p.server.Close()
	}
}
