package headers

import "testing"

func TestIsPattern(t *testing.T) {
	cases := map[string]bool{
		"Cf-*":      true,
		"x-*":       true,
		"*":         false,
		"Cf-Ray":    false,
		"":          false,
		"Cf-*-Tail": false,
	}
	for in, want := range cases {
		if got := IsPattern(in); got != want {
			t.Errorf("IsPattern(%q) = %v, want %v", in, got, want)
		}
	}
}

func TestMatches(t *testing.T) {
	cases := []struct {
		pattern, name string
		want          bool
	}{
		{"Cf-*", "Cf-Connecting-Ip", true},
		{"cf-*", "Cf-Ray", true},
		{"Cf-*", "cf-visitor", true},
		{"Cf-*", "Cf-", true},
		{"Cf-*", "Cf", false},
		{"Cf-*", "Cdn-Loop", false},
		{"Cf-*", "Cfg-Thing", false},
		{"Cdn-Loop", "cdn-loop", true},
		{"Cdn-Loop", "Cdn-Loops", false},
		{"*", "*", true},
		{"*", "Authorization", false},
	}
	for _, tc := range cases {
		if got := Matches(tc.pattern, tc.name); got != tc.want {
			t.Errorf("Matches(%q, %q) = %v, want %v", tc.pattern, tc.name, got, tc.want)
		}
	}
}
