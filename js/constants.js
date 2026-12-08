// Shared constants for the OpenPuck installer. Values mirror tools/flash.py.

/** USB ids of the ESP32-C3 built-in USB-Serial-JTAG port. */
export const USB_VID = 0x303a;
export const USB_PID = 0x1001;
export const USB_FILTERS = [{ usbVendorId: USB_VID, usbProductId: USB_PID }];

/**
 * Porg build: the Waveshare knob's other USB side. Its USB-C port reaches the
 * ESP32-S3 (303a:1001) one way round and the board's second chip, an ESP32
 * behind a WCH CH340 adapter (1a86:7523), the other way. The Connect picker
 * lists the CH340 too, so a wrong-way plug can be spotted and the user told
 * to turn it over, instead of the knob just missing from the list.
 */
export const CH340_VID = 0x1a86;
export const CH340_PID = 0x7523;
export const PICKER_FILTERS = [...USB_FILTERS, { usbVendorId: CH340_VID, usbProductId: CH340_PID }];

/** Flash capacity required by the firmware and full-backup format (the Life Puck). */
export const FLASH_SIZE = 4 * 1024 * 1024;

/**
 * The devices the installer supports. Porg build: PorgPuck on the MetalFab Life
 * Puck, PorgDial on the Waveshare ESP32-S3 knob, and PorgPuck on the Waveshare
 * ESP32-S3 AMOLED 1.75C. All use the chip's built-in USB-Serial-JTAG
 * (303a:1001), so one USB filter covers them.
 *   capacityCode: JEDEC capacity byte of the flash (0x16 = 4 MB, 0x18 = 16 MB, 0x19 = 32 MB)
 *   hasLatch: the Life Puck's power latch and button (the Waveshare boards have neither)
 *   twoChips: the knob's USB-C port reaches a second chip when plugged in the other way
 */
export const DEVICES = {
  puck: {
    id: "puck", product: "PorgPuck", device: "Life Puck", word: "puck",
    chip: "ESP32-C3", flashSize: FLASH_SIZE, capacityCode: 0x16, hasLatch: true, twoChips: false,
    firmwareDir: "firmware/", backupPrefix: "life-puck-backup", guide: "guide.html",
  },
  dial: {
    id: "dial", product: "PorgDial", device: "Waveshare knob", word: "knob",
    chip: "ESP32-S3", flashSize: 16 * 1024 * 1024, capacityCode: 0x18, hasLatch: false, twoChips: true,
    firmwareDir: "firmware/dial/", backupPrefix: "waveshare-knob-backup", guide: "guide.html#dial",
  },
  amoled: {
    id: "amoled", product: "PorgPuck", device: "Waveshare AMOLED 1.75\u2033", word: "board",
    chip: "ESP32-S3", flashSize: 32 * 1024 * 1024, capacityCode: 0x19, hasLatch: false, twoChips: false,
    firmwareDir: "firmware/amoled/", backupPrefix: "waveshare-amoled-backup", guide: "guide.html#amoled",
  },
};

/** The device a full backup belongs to, by its size; null if it matches none. */
export function deviceForBackupSize(size) {
  return Object.values(DEVICES).find((d) => d.flashSize === size) ?? null;
}

export const PARTITION_TABLE_OFFSET = 0x8000;
/** Bytes of the partition table compared to detect a layout change. */
export const PARTITION_TABLE_COMPARE_LEN = 0xc00;
export const PARTITION_ENTRY_SIZE = 32;
export const PARTITION_MAGIC = [0xaa, 0x50];
export const IMAGE_MAGIC = 0xe9;
export const PARTITION_TYPE_DATA = 1;

/** GPIO pins: power latch (output) and power button (reads 1 while pressed). */
export const LATCH_PIN = 7;
export const BUTTON_PIN = 10;

export const IO_MUX_GPIO0 = 0x60009004; // IO_MUX_GPIOn_REG = this + 4 * n
export const GPIO_OUT_W1TS = 0x60004008;
export const GPIO_ENABLE_W1TS = 0x60004024;
export const GPIO_IN = 0x6000403c;
export const GPIO_FUNC0_OUT_SEL = 0x60004554; // + 4 * n
export const MCU_SEL_GPIO = 1 << 12;
export const MCU_SEL_MASK = 0x7 << 12;
export const FUN_IE = 1 << 9;
export const OUT_SEL_SIMPLE_GPIO = 0x80;
/** RTC_CNTL_DIG_PAD_HOLD_REG: bit n holds GPIOn's pad state through chip resets (gpio_hold_en). */
export const DIG_PAD_HOLD_REG = 0x600080d4;

/** Serial buffer size; Chrome overflows with the 255 byte default. */
export const SERIAL_BUFFER_SIZE = 1048576;
export const BAUD_RATE = 115200;

/** Timing (milliseconds). */
export const BUTTON_RELEASE_TIMEOUT_MS = 30000;
export const BUTTON_POLL_MS = 100;
export const BUTTON_SETTLE_MS = 500;
export const PUCK_WAIT_TIMEOUT_MS = 600000;
export const PUCK_SETTLE_MS = 2000;
export const RESET_PULSE_MS = 200;
export const DISCONNECT_TIMEOUT_MS = 5000;
export const MD5_VERIFY_ATTEMPTS = 3;
