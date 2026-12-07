package headers

import "strings"

// wildcardSuffix marks a header name as a prefix pattern ("Cf-*").
const wildcardSuffix = "*"

// IsPattern reports whether name is a prefix pattern: a non-empty prefix
// followed by a single trailing "*". A bare "*" is not a pattern; it would
// strip every header including the credential, so callers reject it.
func IsPattern(name string) bool {
	return len(name) > len(wildcardSuffix) && strings.HasSuffix(name, wildcardSuffix)
}

// Matches reports whether the header name matches pattern, which is
// either an exact header name or a prefix pattern (see IsPattern). The
// comparison is case-insensitive, matching HTTP header semantics, so
// callers may pass canonical or raw spellings.
func Matches(pattern, name string) bool {
	if IsPattern(pattern) {
		prefix := strings.TrimSuffix(pattern, wildcardSuffix)
		return len(name) >= len(prefix) && strings.EqualFold(name[:len(prefix)], prefix)
	}
	return strings.EqualFold(pattern, name)
}
