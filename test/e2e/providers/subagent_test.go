//go:build e2e

package providers_test

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/andyjmorgan/slipspace-gateway/test/e2e/harness"
)

// Subagent identity must not change the client's model, beta opt-ins or effort.
func TestAnthropic_SubagentPreservesRequest(t *testing.T) {
	h := harness.New(t)
	const model = "claude-haiku-e2e-subagent"
	const beta = "context-1m-2025-08-07,interleaved-thinking-2025-05-14"
	h.StageMockResponse(harness.CannedResponse{
		Method: http.MethodPost, Path: "/v1/messages",
		Body: `{"id":"msg_subagent","type":"message","role":"assistant","content":[],"model":"claude-haiku-e2e-subagent","stop_reason":"end_turn"}`,
	})
	headers := http.Header{}
	headers.Set("User-Agent", "claude-cli/2.1.209 (external, sdk-cli)")
	headers.Set("X-Claude-Code-Agent-Id", "subagent-conversation")
	headers.Set("X-Claude-Code-Session-Id", "parent-session")
	headers.Set("Anthropic-Beta", beta)
	body := map[string]any{
		"model": model, "max_tokens": 64,
		"messages":      []map[string]string{{"role": "user", "content": "read the readme"}},
		"tools":         []map[string]any{{"name": "Read", "input_schema": map[string]string{"type": "object"}}},
		"output_config": map[string]string{"effort": "high"},
	}
	for i := range 4 {
		resp := h.PostJSON("/v1/messages", body, headers)
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("request %d: status=%d body=%s", i, resp.StatusCode, resp.Body)
		}
		captured := h.LastCapturedRequest()
		if captured == nil {
			t.Fatal("no upstream request")
		}
		var got struct {
			Model        string `json:"model"`
			OutputConfig struct {
				Effort string `json:"effort"`
			} `json:"output_config"`
		}
		if err := json.Unmarshal([]byte(captured.Body), &got); err != nil {
			t.Fatal(err)
		}
		if got.Model != model || got.OutputConfig.Effort != "high" {
			t.Fatalf("request rewritten: %s", captured.Body)
		}
		if captured.Headers["Anthropic-Beta"] != beta {
			t.Fatalf("beta changed: %v", captured.Headers)
		}
	}
}
