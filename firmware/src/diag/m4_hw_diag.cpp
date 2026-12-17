// VLUU M4.3 — Minimal Physical ESP32-S3 Hardware Diagnostic Firmware
//
// Isolated from production firmware ([env:m4-diag] only).
// Safety guarantees:
// - USB-only power; requires no external components.
// - Does NOT initialize any display, backlight, button, ADC, or external GPIOs.
// - Does NOT modify eFuses, erase flash, mount/format LittleFS, or start Wi-Fi/BLE.
// - Verifies CPU frequency, flash config/size, PSRAM detection + R/W integrity,
//   internal/DMA heap, partition layout (read-only), and bidirectional USB CDC serial.

#include <Arduino.h>
#include <esp_flash.h>
#include <esp_heap_caps.h>
#include <esp_partition.h>
#include <esp_system.h>
#include <stdint.h>
#include <string.h>

namespace {

constexpr uint32_t kSerialBaud = 115200UL;
constexpr uint32_t kHeartbeatIntervalMs = 2000UL;

const char* flashModeName(FlashMode_t mode) {
  switch (mode) {
    case FM_QIO:
      return "QIO";
    case FM_QOUT:
      return "QOUT";
    case FM_DIO:
      return "DIO";
    case FM_DOUT:
      return "DOUT";
    case FM_FAST_READ:
      return "FAST_READ";
    case FM_SLOW_READ:
      return "SLOW_READ";
    default:
      return "UNKNOWN";
  }
}

const char* resetReasonName(esp_reset_reason_t reason) {
  switch (reason) {
    case ESP_RST_POWERON:
      return "POWERON";
    case ESP_RST_EXT:
      return "EXT";
    case ESP_RST_SW:
      return "SW";
    case ESP_RST_PANIC:
      return "PANIC";
    case ESP_RST_INT_WDT:
      return "INT_WDT";
    case ESP_RST_TASK_WDT:
      return "TASK_WDT";
    case ESP_RST_WDT:
      return "WDT";
    case ESP_RST_DEEPSLEEP:
      return "DEEPSLEEP";
    case ESP_RST_BROWNOUT:
      return "BROWNOUT";
    case ESP_RST_USB:
      return "USB";
    default:
      return "OTHER";
  }
}

bool runPsramIntegrityTest(size_t bytes, uint32_t seed, size_t* mismatchCount, uint32_t* elapsedUs) {
  if (mismatchCount) *mismatchCount = 0;
  if (elapsedUs) *elapsedUs = 0;

  if (!psramFound() || ESP.getFreePsram() < bytes) {
    return false;
  }

  const uint32_t t0 = micros();
  uint8_t* buf = static_cast<uint8_t*>(ps_malloc(bytes));
  if (!buf) {
    return false;
  }

  for (size_t i = 0; i < bytes; ++i) {
    buf[i] = static_cast<uint8_t>(((i * 131U) ^ (i >> 8) ^ seed) & 0xFFU);
  }

  size_t mismatches = 0;
  for (size_t i = 0; i < bytes; ++i) {
    const uint8_t expected = static_cast<uint8_t>(((i * 131U) ^ (i >> 8) ^ seed) & 0xFFU);
    if (buf[i] != expected) {
      ++mismatches;
    }
  }

  free(buf);
  const uint32_t t1 = micros();

  if (mismatchCount) *mismatchCount = mismatches;
  if (elapsedUs) *elapsedUs = static_cast<uint32_t>(t1 - t0);
  return mismatches == 0;
}

void printPartitionInfo(esp_partition_type_t type, esp_partition_subtype_t subtype, const char* label) {
  const esp_partition_t* p = esp_partition_find_first(type, subtype, label);
  if (!p) {
    Serial.printf("PART_%s  : NOT_FOUND\n", label ? label : "unknown");
    return;
  }
  Serial.printf("PART_%-8s : offset=0x%06lx size=%lu B (0x%lx)\n",
                p->label,
                static_cast<unsigned long>(p->address),
                static_cast<unsigned long>(p->size),
                static_cast<unsigned long>(p->size));
}

void printDiagnosticReport() {
  uint32_t physicalFlashBytes = 0;
  const esp_err_t flashErr = esp_flash_get_size(nullptr, &physicalFlashBytes);

  Serial.println();
  Serial.println("=== VLUU M4.3 HARDWARE DIAGNOSTIC START ===");
  Serial.printf("CHIP_MODEL    : %s\n", ESP.getChipModel());
  Serial.printf("CHIP_REV      : %u\n", static_cast<unsigned>(ESP.getChipRevision()));
  Serial.printf("CHIP_CORES    : %u\n", static_cast<unsigned>(ESP.getChipCores()));
  Serial.printf("CPU_FREQ_MHZ  : %lu\n", static_cast<unsigned long>(ESP.getCpuFreqMHz()));
  Serial.printf("XTAL_FREQ_MHZ : %lu\n", static_cast<unsigned long>(getXtalFrequencyMhz()));
  Serial.printf("APB_FREQ_HZ   : %lu\n", static_cast<unsigned long>(getApbFrequency()));
  Serial.printf("SDK_VERSION   : %s\n", ESP.getSdkVersion());
  Serial.printf("RESET_REASON  : %s (%d)\n", resetReasonName(esp_reset_reason()), static_cast<int>(esp_reset_reason()));

  Serial.printf("FLASH_SDK_B   : %lu\n", static_cast<unsigned long>(ESP.getFlashChipSize()));
  if (flashErr == ESP_OK) {
    Serial.printf("FLASH_PHYS_B  : %lu\n", static_cast<unsigned long>(physicalFlashBytes));
  } else {
    Serial.printf("FLASH_PHYS_B  : ERROR(%d)\n", static_cast<int>(flashErr));
  }
  Serial.printf("FLASH_SPEED_HZ: %lu\n", static_cast<unsigned long>(ESP.getFlashChipSpeed()));
  Serial.printf("FLASH_MODE    : %s\n", flashModeName(ESP.getFlashChipMode()));

  printPartitionInfo(ESP_PARTITION_TYPE_DATA, ESP_PARTITION_SUBTYPE_DATA_NVS, "nvs");
  printPartitionInfo(ESP_PARTITION_TYPE_APP, ESP_PARTITION_SUBTYPE_APP_OTA_0, "app0");
  printPartitionInfo(ESP_PARTITION_TYPE_DATA, ESP_PARTITION_SUBTYPE_DATA_LITTLEFS, "littlefs");
  printPartitionInfo(ESP_PARTITION_TYPE_DATA, ESP_PARTITION_SUBTYPE_DATA_COREDUMP, "coredump");

  const bool hasPsram = psramFound();
  const size_t psramBefore = ESP.getFreePsram();
  Serial.printf("PSRAM_FOUND   : %d\n", hasPsram ? 1 : 0);
  Serial.printf("PSRAM_SIZE_B  : %lu\n", static_cast<unsigned long>(ESP.getPsramSize()));
  Serial.printf("PSRAM_FREE_B  : %lu\n", static_cast<unsigned long>(psramBefore));
  Serial.printf("PSRAM_MIN_B   : %lu\n", static_cast<unsigned long>(ESP.getMinFreePsram()));
  Serial.printf("PSRAM_MAXBLK_B: %lu\n", static_cast<unsigned long>(ESP.getMaxAllocPsram()));
  Serial.printf("SPIRAM_CAPS_B : total=%lu free=%lu largest=%lu\n",
                static_cast<unsigned long>(heap_caps_get_total_size(MALLOC_CAP_SPIRAM)),
                static_cast<unsigned long>(heap_caps_get_free_size(MALLOC_CAP_SPIRAM)),
                static_cast<unsigned long>(heap_caps_get_largest_free_block(MALLOC_CAP_SPIRAM)));

  size_t mm256 = 0;
  uint32_t us256 = 0;
  const bool ok256 = runPsramIntegrityTest(262144U, 0x5AU, &mm256, &us256);
  Serial.printf("PSRAM_RW_256K : %s (mismatches=%lu, elapsed_us=%lu)\n",
                ok256 ? "PASS" : "FAIL",
                static_cast<unsigned long>(mm256),
                static_cast<unsigned long>(us256));

  size_t mm512 = 0;
  uint32_t us512 = 0;
  const bool ok512 = runPsramIntegrityTest(524288U, 0xA5U, &mm512, &us512);
  const size_t psramAfter = ESP.getFreePsram();
  Serial.printf("PSRAM_RW_512K : %s (mismatches=%lu, elapsed_us=%lu, free_delta=%ld)\n",
                ok512 ? "PASS" : "FAIL",
                static_cast<unsigned long>(mm512),
                static_cast<unsigned long>(us512),
                static_cast<long>(psramAfter) - static_cast<long>(psramBefore));

  Serial.printf("HEAP_SIZE_B   : %lu\n", static_cast<unsigned long>(ESP.getHeapSize()));
  Serial.printf("HEAP_FREE_B   : %lu\n", static_cast<unsigned long>(ESP.getFreeHeap()));
  Serial.printf("HEAP_MIN_B    : %lu\n", static_cast<unsigned long>(ESP.getMinFreeHeap()));
  Serial.printf("HEAP_MAXBLK_B : %lu\n", static_cast<unsigned long>(ESP.getMaxAllocHeap()));
  Serial.printf("INT_CAPS_B    : total=%lu free=%lu largest=%lu\n",
                static_cast<unsigned long>(heap_caps_get_total_size(MALLOC_CAP_INTERNAL)),
                static_cast<unsigned long>(heap_caps_get_free_size(MALLOC_CAP_INTERNAL)),
                static_cast<unsigned long>(heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL)));
  Serial.printf("DMA_CAPS_B    : total=%lu free=%lu largest=%lu\n",
                static_cast<unsigned long>(heap_caps_get_total_size(MALLOC_CAP_DMA)),
                static_cast<unsigned long>(heap_caps_get_free_size(MALLOC_CAP_DMA)),
                static_cast<unsigned long>(heap_caps_get_largest_free_block(MALLOC_CAP_DMA)));

  Serial.printf("BUILD_FLAGS   : BOARD_HAS_PSRAM=%d USB_MODE=%d USB_CDC_ON_BOOT=%d\n",
#ifdef BOARD_HAS_PSRAM
                1,
#else
                0,
#endif
#ifdef ARDUINO_USB_MODE
                ARDUINO_USB_MODE,
#else
                -1,
#endif
#ifdef ARDUINO_USB_CDC_ON_BOOT
                ARDUINO_USB_CDC_ON_BOOT
#else
                -1
#endif
  );

  Serial.printf("SDK_PSRAM_CFG : quad=%d oct=%d speed_mhz=%d\n",
#ifdef CONFIG_SPIRAM_MODE_QUAD
                CONFIG_SPIRAM_MODE_QUAD,
#else
                0,
#endif
#ifdef CONFIG_SPIRAM_MODE_OCT
                CONFIG_SPIRAM_MODE_OCT,
#else
                0,
#endif
#ifdef CONFIG_SPIRAM_SPEED
                CONFIG_SPIRAM_SPEED
#else
                0
#endif
  );

  Serial.println("GPIO_INIT     : NONE (external display/backlight/buttons untouched)");
  Serial.println("=== VLUU M4.3 HARDWARE DIAGNOSTIC END ===");
}

char gCmdBuf[32];
size_t gCmdLen = 0;
uint32_t gLastHeartbeatMs = 0;

void handleSerialInput() {
  while (Serial.available() > 0) {
    const char c = static_cast<char>(Serial.read());
    if (c == '\r') {
      continue;
    }
    if (c == '\n') {
      gCmdBuf[gCmdLen] = '\0';
      if (strcmp(gCmdBuf, "PING") == 0) {
        Serial.printf("PONG uptime_ms=%lu\n", static_cast<unsigned long>(millis()));
      } else if (strcmp(gCmdBuf, "REPORT") == 0) {
        printDiagnosticReport();
      } else if (gCmdLen > 0) {
        Serial.printf("ECHO:%s\n", gCmdBuf);
      }
      gCmdLen = 0;
    } else if (gCmdLen + 1 < sizeof(gCmdBuf)) {
      gCmdBuf[gCmdLen++] = c;
    }
  }
}

}  // namespace

void setup() {
  Serial.begin(kSerialBaud);
  // Allow native USB CDC to settle on host without blocking indefinitely when headless.
  const uint32_t startMs = millis();
  while (!Serial && static_cast<uint32_t>(millis() - startMs) < 3000UL) {
    delay(25);
  }
  delay(200);
  printDiagnosticReport();
  gLastHeartbeatMs = millis();
}

void loop() {
  handleSerialInput();

  const uint32_t nowMs = millis();
  if (static_cast<uint32_t>(nowMs - gLastHeartbeatMs) >= kHeartbeatIntervalMs) {
    gLastHeartbeatMs = nowMs;
    Serial.printf("[M4.3-HB] uptime_ms=%lu free_heap=%lu free_psram=%lu\n",
                  static_cast<unsigned long>(nowMs),
                  static_cast<unsigned long>(ESP.getFreeHeap()),
                  static_cast<unsigned long>(ESP.getFreePsram()));
  }
  delay(10);
}
