package main

import (
	"github.com/andyjmorgan/slipspace-gateway/internal/config"
	"github.com/andyjmorgan/slipspace-gateway/internal/middleware/bodycapture"
)

// testBodyLimits is the production default, for tests that build the data
// plane without going through config.LoadEnv.
var testBodyLimits = bodycapture.Limits{
	MaxBodyBytes:     config.DefaultMaxRequestBodyBytes,
	MaxInFlightBytes: config.DefaultMaxInFlightBodyBytes,
}
