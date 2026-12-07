package rules

import (
	"fmt"
	"net/url"
	"strings"

	"gopkg.in/yaml.v3"

	"github.com/andyjmorgan/slipspace-gateway/models"
)

// Action is the polymorphic interface implemented by every concrete action
// type plus the UnknownAction fallback. ActionType returns the "type"
// discriminator carried on the wire.
type Action interface {
	ActionType() string

	isAction()
}

// Outcome reports the effect of applying an Action. Terminate signals the
// pipeline to short-circuit; Response is populated when the action returns a
// synthetic response to the client.
type Outcome struct {
	// Terminate, when true, halts the pipeline after this action.
	Terminate bool

	// Response, when non-nil, is the synthetic response the pipeline should
	// return to the client instead of forwarding upstream.
	Response *Response
}

// Response is the synthetic response payload produced by a terminating
// action. The pipeline turns this into a real HTTP response back to the
// client.
type Response struct {
	// StatusCode is the HTTP status returned to the client.
	StatusCode int

	// Body is the raw response body bytes.
	Body []byte

	// BodyType selects the Content-Type family; the pipeline maps this to
	// the actual Content-Type header.
	BodyType StatusCodeBodyType
}

// requireNonEmpty is the shared load-time check behind every action's
// validate() hook: field must be non-empty after trimming, else
// ErrEmptyActionField wrapped with the action type and field name so the
// loader's error points at the exact key to fix.
func requireNonEmpty(actionType, field, value string) error {
	if strings.TrimSpace(value) == "" {
		return fmt.Errorf("%s: %s: %w", actionType, field, ErrEmptyActionField)
	}
	return nil
}

// ChangeProviderAction switches the upstream provider for the request
// (state.Provider). Under v2 the stable model-keyed redirect is expressed as
// a binding on the Configuration; a rule-authored changeProvider is the
// conditional override and takes precedence over the binding: it raises
// state.ProviderOverridden, and the resilience orchestrator then bypasses the
// binding-derived group / alias and collapses to one attempt on the rule's
// provider (selection.RuleOverrideResilienceConfig, internal/selection/
// resilience.go; GitHub issue #294). The same action type doubles as the
// orchestrator's internal per-target primitive (selection.ProviderSwitchActions).
// After rules run, the handler re-resolves transport from the post-rule
// provider via selection.ResolveTarget, and the credential is minted at the
// single mint site (cmd/gateway/destination.go::resolveCredentialHeaders,
// invariant #6). There is no endpoint mapping table (invariant #7).
type ChangeProviderAction struct {
	// Type is the polymorphic discriminator; always "changeProvider".
	Type string `yaml:"type" json:"type"`

	// NewProvider is the provider name to route to. Must exist in providers.yaml.
	NewProvider string `yaml:"newProvider" json:"new_provider"`

	models.DynamicProperties `yaml:",inline"`
}

// ActionType returns the "changeProvider" discriminator.
func (ChangeProviderAction) ActionType() string { return "changeProvider" }

func (ChangeProviderAction) isAction() {}

// UnmarshalJSON routes unknown fields through DynamicProperties.
func (a *ChangeProviderAction) UnmarshalJSON(data []byte) error {
	return models.UnmarshalDynamic(data, a)
}

// MarshalJSON merges DynamicProperties.Extra back into the wire payload.
func (a ChangeProviderAction) MarshalJSON() ([]byte, error) { return models.MarshalDynamic(a) }

// validate rejects an empty newProvider at config load. Whether the provider
// exists is a cross-reference the config validator owns.
func (a *ChangeProviderAction) validate() error {
	return requireNonEmpty(a.ActionType(), "newProvider", a.NewProvider)
}

// TranslateAction marks the request for cross-provider protocol translation:
// the inbound request (in its source protocol) is rewritten to TargetProtocol
// on the way upstream, and the upstream response is translated back to the
// source protocol on the way out. Non-terminating and orthogonal to
// changeProvider — translate alone retargets the dialect on the same provider
// (a multi-protocol backend speaks several), changeProvider alone moves
// provider at the same dialect, and the two compose for move-and-translate.
//
// The destination builder is the single site that detects source != target and
// attaches the registered translator; an undeclared protocol mismatch (a
// mismatch with no translate action) is a resolution error, never a silent
// passthrough. Translation is never inferred — multi-protocol backends make
// inference ambiguous, so it must be declared here.
type TranslateAction struct {
	// Type is the polymorphic discriminator; always "translate".
	Type string `yaml:"type" json:"type"`

	// TargetProtocol is the upstream wire protocol to translate the request
	// into (e.g. "chat", "messages"). Must be a protocol the resolved provider
	// serves and for which a translator from the source protocol is
	// registered — both cross-checked fail-closed at destination resolution;
	// only emptiness is rejected at config load.
	TargetProtocol string `yaml:"targetProtocol" json:"target_protocol"`

	models.DynamicProperties `yaml:",inline"`
}

// ActionType returns the "translate" discriminator.
func (TranslateAction) ActionType() string { return "translate" }

func (TranslateAction) isAction() {}

// UnmarshalJSON routes unknown fields through DynamicProperties.
func (a *TranslateAction) UnmarshalJSON(data []byte) error {
	return models.UnmarshalDynamic(data, a)
}

// MarshalJSON merges DynamicProperties.Extra back into the wire payload.
func (a TranslateAction) MarshalJSON() ([]byte, error) { return models.MarshalDynamic(a) }

// validate rejects an empty TargetProtocol at config load. The deeper
// cross-references — provider serves the protocol, and a translator exists for
// the source->target pair — need provider and registry context and are
// enforced fail-closed when the destination is resolved.
func (a *TranslateAction) validate() error {
	if strings.TrimSpace(a.TargetProtocol) == "" {
		return ErrEmptyTranslateTarget
	}
	return nil
}

// ChangeModelNameAction rewrites the model name in the request body.
type ChangeModelNameAction struct {
	// Type is the polymorphic discriminator; always "changeModelName".
	Type string `yaml:"type" json:"type"`

	// NewModelName is the replacement model identifier written into the
	// request body's model field.
	NewModelName string `yaml:"newModelName" json:"new_model_name"`

	models.DynamicProperties `yaml:",inline"`
}

// ActionType returns the "changeModelName" discriminator.
func (ChangeModelNameAction) ActionType() string { return "changeModelName" }

func (ChangeModelNameAction) isAction() {}

// UnmarshalJSON routes unknown fields through DynamicProperties.
func (a *ChangeModelNameAction) UnmarshalJSON(data []byte) error {
	return models.UnmarshalDynamic(data, a)
}

// MarshalJSON merges DynamicProperties.Extra back into the wire payload.
func (a ChangeModelNameAction) MarshalJSON() ([]byte, error) { return models.MarshalDynamic(a) }

// validate rejects an empty newModelName at config load.
func (a *ChangeModelNameAction) validate() error {
	return requireNonEmpty(a.ActionType(), "newModelName", a.NewModelName)
}

// ChangeUrlAction records an upstream base-URL override in
// MutableState.UpstreamURL. Inert under v2: the data plane never reads that
// field. Transport is re-resolved from post-rule state via
// selection.ResolveTarget, so this action has no effect on where the request
// is forwarded.
type ChangeUrlAction struct {
	// Type is the polymorphic discriminator; always "changeUrl".
	Type string `yaml:"type" json:"type"`

	// NewURL replaces the resolved provider's BaseURL for this single
	// request only.
	NewURL string `yaml:"newUrl" json:"new_url"`

	models.DynamicProperties `yaml:",inline"`
}

// ActionType returns the "changeUrl" discriminator.
func (ChangeUrlAction) ActionType() string { return "changeUrl" }

func (ChangeUrlAction) isAction() {}

// UnmarshalJSON routes unknown fields through DynamicProperties.
func (a *ChangeUrlAction) UnmarshalJSON(data []byte) error {
	return models.UnmarshalDynamic(data, a)
}

// MarshalJSON merges DynamicProperties.Extra back into the wire payload.
func (a ChangeUrlAction) MarshalJSON() ([]byte, error) { return models.MarshalDynamic(a) }

// validate rejects an empty or unparsable newUrl at config load. The action
// is inert under v2, but a malformed value is still an authoring mistake
// the runtime would otherwise report on every match.
func (a *ChangeUrlAction) validate() error {
	if err := requireNonEmpty(a.ActionType(), "newUrl", a.NewURL); err != nil {
		return err
	}
	if _, err := url.Parse(strings.TrimSpace(a.NewURL)); err != nil {
		return fmt.Errorf("%s: newUrl: %w: %v", a.ActionType(), ErrInvalidActionField, err)
	}
	return nil
}

// ChangeApiKeyAction overrides the upstream API key for this request. When
// UseSlipSpaceKey is true the inbound SlipSpace key is forwarded instead, for
// passthrough scenarios.
type ChangeApiKeyAction struct {
	// Type is the polymorphic discriminator; always "changeApiKey".
	Type string `yaml:"type" json:"type"`

	// APIKey is the literal upstream key substituted on the way out. Ignored
	// when UseSlipSpaceKey is true.
	APIKey string `yaml:"apiKey,omitempty" json:"api_key,omitempty"`

	// UseSlipSpaceKey, when true, forwards the inbound SlipSpace-issued bearer
	// verbatim instead of substituting an upstream credential — used for
	// passthrough auth scenarios.
	UseSlipSpaceKey bool `yaml:"useSlipSpaceKey,omitempty" json:"use_slipspace_key,omitempty"`

	models.DynamicProperties `yaml:",inline"`
}

// ActionType returns the "changeApiKey" discriminator.
func (ChangeApiKeyAction) ActionType() string { return "changeApiKey" }

func (ChangeApiKeyAction) isAction() {}

// UnmarshalJSON routes unknown fields through DynamicProperties.
func (a *ChangeApiKeyAction) UnmarshalJSON(data []byte) error {
	return models.UnmarshalDynamic(data, a)
}

// MarshalJSON merges DynamicProperties.Extra back into the wire payload.
func (a ChangeApiKeyAction) MarshalJSON() ([]byte, error) { return models.MarshalDynamic(a) }

// validate rejects an empty apiKey at config load unless useSlipSpaceKey is
// set, in which case the literal key is ignored and may be omitted.
func (a *ChangeApiKeyAction) validate() error {
	if a.UseSlipSpaceKey {
		return nil
	}
	return requireNonEmpty(a.ActionType(), "apiKey", a.APIKey)
}

// SetHeaderAction modifies an HTTP header on the outgoing request.
type SetHeaderAction struct {
	// Type is the polymorphic discriminator; always "setHeader".
	Type string `yaml:"type" json:"type"`

	// HeaderName is the header to modify on the outgoing request. With
	// HeaderRemove it may end in a single "*" to strip every header with
	// that prefix (case-insensitive), e.g. "Cf-*".
	HeaderName string `yaml:"headerName" json:"header_name"`

	// HeaderAction selects how HeaderValue is applied — Set, Append,
	// Prepend, or Remove.
	HeaderAction HeaderOp `yaml:"headerAction" json:"header_action"`

	// HeaderValue is the value applied per HeaderAction. Ignored for
	// HeaderRemove.
	HeaderValue string `yaml:"headerValue,omitempty" json:"header_value,omitempty"`

	models.DynamicProperties `yaml:",inline"`
}

// ActionType returns the "setHeader" discriminator.
func (SetHeaderAction) ActionType() string { return "setHeader" }

func (SetHeaderAction) isAction() {}

// UnmarshalJSON routes unknown fields through DynamicProperties.
func (a *SetHeaderAction) UnmarshalJSON(data []byte) error {
	return models.UnmarshalDynamic(data, a)
}

// MarshalJSON merges DynamicProperties.Extra back into the wire payload.
func (a SetHeaderAction) MarshalJSON() ([]byte, error) { return models.MarshalDynamic(a) }

// validate rejects an empty headerName and a headerAction outside the
// HeaderOp set at config load. headerValue is not required: Remove ignores
// it, and an intentionally empty Set is a legitimate way to blank a header.
func (a *SetHeaderAction) validate() error {
	if err := requireNonEmpty(a.ActionType(), "headerName", a.HeaderName); err != nil {
		return err
	}
	switch a.HeaderAction {
	case HeaderSet, HeaderAppend, HeaderPrepend, HeaderRemove:
	default:
		return fmt.Errorf("%s: headerAction: %w: %q", a.ActionType(), ErrInvalidActionField, a.HeaderAction)
	}
	return a.validateWildcard()
}

// validateWildcard enforces the headerName wildcard shape. A single
// trailing "*" turns the name into a prefix pattern ("Cf-*"), accepted only
// with Remove: Set / Append / Prepend need one concrete header to write.
// A bare "*" and a "*" anywhere but the end are rejected — the former would
// strip every header including the minted credential, the latter is not a
// supported pattern shape.
func (a *SetHeaderAction) validateWildcard() error {
	name := strings.TrimSpace(a.HeaderName)
	idx := strings.Index(name, "*")
	if idx < 0 {
		return nil
	}
	if name == "*" || idx != len(name)-1 {
		return fmt.Errorf("%s: headerName: %w: %q: wildcard must be a single trailing '*' after a non-empty prefix", a.ActionType(), ErrInvalidActionField, a.HeaderName)
	}
	if a.HeaderAction != HeaderRemove {
		return fmt.Errorf("%s: headerName: %w: %q: wildcard names are only valid with headerAction Remove", a.ActionType(), ErrInvalidActionField, a.HeaderName)
	}
	return nil
}

// AppendQueryStringAction appends a query-string parameter to the outgoing
// URL.
type AppendQueryStringAction struct {
	// Type is the polymorphic discriminator; always "appendQueryString".
	Type string `yaml:"type" json:"type"`

	// Key is the query-string parameter name.
	Key string `yaml:"key" json:"key"`

	// Value is the query-string parameter value.
	Value string `yaml:"value" json:"value"`

	models.DynamicProperties `yaml:",inline"`
}

// ActionType returns the "appendQueryString" discriminator.
func (AppendQueryStringAction) ActionType() string { return "appendQueryString" }

func (AppendQueryStringAction) isAction() {}

// UnmarshalJSON routes unknown fields through DynamicProperties.
func (a *AppendQueryStringAction) UnmarshalJSON(data []byte) error {
	return models.UnmarshalDynamic(data, a)
}

// MarshalJSON merges DynamicProperties.Extra back into the wire payload.
func (a AppendQueryStringAction) MarshalJSON() ([]byte, error) { return models.MarshalDynamic(a) }

// validate rejects an empty key at config load. An empty value is allowed
// (?flag= is a valid query parameter).
func (a *AppendQueryStringAction) validate() error {
	return requireNonEmpty(a.ActionType(), "key", a.Key)
}

// ReturnStatusCodeAction is a TERMINATING action that short-circuits the
// pipeline and returns a synthetic response to the client.
type ReturnStatusCodeAction struct {
	// Type is the polymorphic discriminator; always "returnStatusCode".
	Type string `yaml:"type" json:"type"`

	// StatusCode is the HTTP status returned to the client.
	StatusCode int `yaml:"statusCode" json:"status_code"`

	// Body is the response body sent to the client.
	Body string `yaml:"body,omitempty" json:"body,omitempty"`

	// BodyType selects the Content-Type family applied to Body.
	BodyType StatusCodeBodyType `yaml:"bodyType,omitempty" json:"body_type,omitempty"`

	models.DynamicProperties `yaml:",inline"`
}

// ActionType returns the "returnStatusCode" discriminator.
func (ReturnStatusCodeAction) ActionType() string { return "returnStatusCode" }

func (ReturnStatusCodeAction) isAction() {}

// UnmarshalJSON routes unknown fields through DynamicProperties.
func (a *ReturnStatusCodeAction) UnmarshalJSON(data []byte) error {
	return models.UnmarshalDynamic(data, a)
}

// MarshalJSON merges DynamicProperties.Extra back into the wire payload.
func (a ReturnStatusCodeAction) MarshalJSON() ([]byte, error) { return models.MarshalDynamic(a) }

// validate rejects a statusCode outside [100, 599] — including the zero
// value of an omitted key — at config load. The runtime still coerces an
// out-of-band code to 500 as belt-and-braces.
func (a *ReturnStatusCodeAction) validate() error {
	if a.StatusCode < 100 || a.StatusCode > 599 {
		return fmt.Errorf("%s: statusCode: %w: %d (want 100-599)", a.ActionType(), ErrInvalidActionField, a.StatusCode)
	}
	return nil
}

// LlmImpersonationAction is a TERMINATING action that answers the client
// directly, without contacting upstream. Useful for blocked-content
// responses.
//
// What ships today is a stub: the evaluator returns Message verbatim as a
// 200 text/plain body, NOT a provider-shaped completion envelope, so an
// SDK pointed at the gateway sees an unparseable body rather than a fake
// chat.completion. The per-provider response-shape synthesisers
// (chat.completion / response / message / candidates, plus their streaming
// variants) are deferred to v1.0.3+. The stub is deliberately honest —
// see internal/middleware/rules/actions.go (applyLlmImpersonation) and
// docs/actions.md.
type LlmImpersonationAction struct {
	// Type is the polymorphic discriminator; always "llmImpersonation".
	Type string `yaml:"type" json:"type"`

	// Message is the synthetic completion text. Emitted as a bare
	// text/plain body until the per-provider synthesisers land; it is not
	// wrapped in the upstream provider's response shape today.
	Message string `yaml:"message" json:"message"`

	models.DynamicProperties `yaml:",inline"`
}

// ActionType returns the "llmImpersonation" discriminator.
func (LlmImpersonationAction) ActionType() string { return "llmImpersonation" }

func (LlmImpersonationAction) isAction() {}

// UnmarshalJSON routes unknown fields through DynamicProperties.
func (a *LlmImpersonationAction) UnmarshalJSON(data []byte) error {
	return models.UnmarshalDynamic(data, a)
}

// MarshalJSON merges DynamicProperties.Extra back into the wire payload.
func (a LlmImpersonationAction) MarshalJSON() ([]byte, error) { return models.MarshalDynamic(a) }

// validate rejects an empty message at config load.
func (a *LlmImpersonationAction) validate() error {
	return requireNonEmpty(a.ActionType(), "message", a.Message)
}

// AddTagAction attaches a tag to the request as it flows through the
// engine. Tags are set-membership values (deduplicated by
// MutableState.AddTag, kept in first-attach order — never sorted)
// — multiple addTag actions across the rule chain accumulate onto
// the same request. The reporter surfaces them on gateway.request,
// the live-feed Entry, and a side-channel gateway.tags.applied.total
// counter.
//
// Downstream rules can match on accumulated tags via TagCondition,
// which makes addTag both a side-effect and an input to subsequent
// rules. Rule order in Configuration.RuleNames is the producer/
// consumer ordering — put the tag-producing rule before the
// tag-consuming rule.
type AddTagAction struct {
	// Type is the polymorphic discriminator; always "addTag".
	Type string `yaml:"type" json:"type"`

	// Tag is the tag string to attach. Trimmed and required —
	// empty values are rejected at config load (validate) and again at
	// evaluate time so misconfigured rules do not silently no-op.
	// Convention: free-form strings;
	// operators often use a `prefix:value` form (e.g. "tier:gold",
	// "audit:pii") to namespace.
	Tag string `yaml:"tag" json:"tag"`

	models.DynamicProperties `yaml:",inline"`
}

// ActionType returns the "addTag" discriminator.
func (AddTagAction) ActionType() string { return "addTag" }

func (AddTagAction) isAction() {}

// UnmarshalJSON routes unknown fields through DynamicProperties.
func (a *AddTagAction) UnmarshalJSON(data []byte) error {
	return models.UnmarshalDynamic(data, a)
}

// MarshalJSON merges DynamicProperties.Extra back into the wire payload.
func (a AddTagAction) MarshalJSON() ([]byte, error) { return models.MarshalDynamic(a) }

// validate rejects an empty tag at config load.
func (a *AddTagAction) validate() error {
	return requireNonEmpty(a.ActionType(), "tag", a.Tag)
}

// UseResiliencePolicyAction is INERT under v2 and retained only so
// existing YAML keeps parsing. It writes state.PolicyRef, but nothing
// reads it: v2 resolves resilience from the Configuration's binding —
// selection synthesises a ResilienceConfig and stashes it on the
// request context, and the orchestrator prefers that over PolicyRef
// (internal/middleware/resilience/middleware.go). The gateway also
// wires the by-name PolicyLookup to nil (cmd/gateway/handler.go).
//
// The v1 top-level `resilience_policies:` library it used to reference
// no longer exists — groups replaced it (contracts/config.GroupsConfig),
// and a binding names a group directly. Bind resilience with a binding
// edit, not this action. See docs/actions.md and docs/resilience.md.
type UseResiliencePolicyAction struct {
	// Type is the polymorphic discriminator; always "useResiliencePolicy".
	Type string `yaml:"type" json:"type"`

	// PolicyName is the v1 policy name. Only emptiness is rejected at
	// config load (validate); there is no cross-reference check, because
	// there is no v2 library to check it against, and nothing reads the
	// state it writes, so any non-empty value (including an unknown one)
	// loads clean and is a runtime no-op.
	PolicyName string `yaml:"policyName" json:"policy_name"`

	models.DynamicProperties `yaml:",inline"`
}

// ActionType returns the "useResiliencePolicy" discriminator.
func (UseResiliencePolicyAction) ActionType() string { return "useResiliencePolicy" }

func (UseResiliencePolicyAction) isAction() {}

// UnmarshalJSON routes unknown fields through DynamicProperties.
func (a *UseResiliencePolicyAction) UnmarshalJSON(data []byte) error {
	return models.UnmarshalDynamic(data, a)
}

// MarshalJSON merges DynamicProperties.Extra back into the wire payload.
func (a UseResiliencePolicyAction) MarshalJSON() ([]byte, error) { return models.MarshalDynamic(a) }

// validate rejects an empty policyName at config load. The action is inert
// under v2, but its single field is still required by the schema.
func (a *UseResiliencePolicyAction) validate() error {
	return requireNonEmpty(a.ActionType(), "policyName", a.PolicyName)
}

// UnknownAction is the catch-all fallback for any action discriminator the
// registry does not recognise. Type carries the unknown discriminator value
// and every other JSON field lands in DynamicProperties.Extra so the action
// round-trips intact.
type UnknownAction struct {
	// Type holds the unknown discriminator value verbatim so it can be
	// re-emitted on marshal.
	Type string `yaml:"type" json:"type"`

	models.DynamicProperties `yaml:",inline"`
}

// ActionType returns the unknown discriminator value verbatim.
func (a UnknownAction) ActionType() string { return a.Type }

func (UnknownAction) isAction() {}

// UnmarshalJSON routes unknown fields through DynamicProperties.
func (a *UnknownAction) UnmarshalJSON(data []byte) error {
	return models.UnmarshalDynamic(data, a)
}

// MarshalJSON merges DynamicProperties.Extra back into the wire payload.
func (a UnknownAction) MarshalJSON() ([]byte, error) { return models.MarshalDynamic(a) }

var actionRegistry = models.PolymorphicRegistry[Action]{
	DiscriminatorField: "type",
	Factories: map[string]func() Action{
		"changeProvider":      func() Action { return &ChangeProviderAction{} },
		"translate":           func() Action { return &TranslateAction{} },
		"changeModelName":     func() Action { return &ChangeModelNameAction{} },
		"changeUrl":           func() Action { return &ChangeUrlAction{} },
		"changeApiKey":        func() Action { return &ChangeApiKeyAction{} },
		"setHeader":           func() Action { return &SetHeaderAction{} },
		"appendQueryString":   func() Action { return &AppendQueryStringAction{} },
		"returnStatusCode":    func() Action { return &ReturnStatusCodeAction{} },
		"llmImpersonation":    func() Action { return &LlmImpersonationAction{} },
		"addTag":              func() Action { return &AddTagAction{} },
		"useResiliencePolicy": func() Action { return &UseResiliencePolicyAction{} },
		"rewriteField":        func() Action { return &RewriteFieldAction{} },
		"removeField":         func() Action { return &RemoveFieldAction{} },
		"appendField":         func() Action { return &AppendFieldAction{} },
	},
	Fallback: func(disc string) Action { return &UnknownAction{Type: disc} },
}

// UnmarshalAction decodes a single Action, dispatching on the "type"
// discriminator and falling back to UnknownAction for any unrecognised value
// so the payload round-trips intact.
func UnmarshalAction(data []byte) (Action, error) {
	return actionRegistry.UnmarshalOne(data)
}

// DecodeActionYAMLNode dispatches a YAML node to the concrete action
// type by inspecting its "type" key, with UnknownAction fallback.
// Exported so contracts/resilience can decode Target.Actions through
// the same polymorphic registry the rules engine uses, without
// duplicating the dispatch logic.
func DecodeActionYAMLNode(node *yaml.Node) (Action, error) {
	return decodeActionNode(node)
}

// decodeActionNode dispatches a YAML node to the concrete action type by
// inspecting its "type" key. Unknown discriminators fall back to
// UnknownAction for parity with the JSON path.
func decodeActionNode(node *yaml.Node) (Action, error) {
	if node.Kind != yaml.MappingNode {
		return nil, fmt.Errorf("rules: action: expected mapping, got %v", node.Kind)
	}
	disc, err := peekYAMLDiscriminator(node, "type")
	if err != nil {
		return nil, err
	}
	factory, ok := actionRegistry.Factories[disc]
	if !ok {
		ua := &UnknownAction{Type: disc}
		if err := decodeUnknownYAMLNode(node, &ua.DynamicProperties); err != nil {
			return nil, err
		}
		return ua, nil
	}
	act := factory()
	if err := node.Decode(act); err != nil {
		return nil, fmt.Errorf("rules: action %q: %w", disc, err)
	}
	return act, nil
}
