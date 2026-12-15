#pragma once

#include <stdint.h>

#include "vluu/types.h"

namespace vluu {

struct AppRuntime;

// Boot diagnostics, watchdog management, periodic serial health summaries,
// and power-management helpers (explicitly distinguishing display sleep vs
// deep sleep and avoiding unverified hardware assumptions).
class HealthMonitor {
 public:
  HealthMonitor() = default;

  void probeHardware(HardwareCapabilities* caps);
  void initWatchdog(uint32_t timeoutSec = VLUU_WDT_TIMEOUT_SEC);
  void feedWatchdog();

  void logBootSummary(const AppRuntime& rt);
  void tick(const AppRuntime& rt, uint32_t nowMs);
  void logRuntimeSnapshot(const AppRuntime& rt, uint32_t nowMs);

 private:
  bool wdtEnabled_ = false;
  uint32_t lastLogMs_ = 0;
};

} // namespace vluu
