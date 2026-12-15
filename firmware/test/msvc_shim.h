#pragma once
#ifdef _MSC_VER
#include <stdint.h>
#include <stdlib.h>
#ifndef __builtin_bswap16
#define __builtin_bswap16 _byteswap_ushort
#endif
static inline unsigned long millis() { return 0; }
static inline void delay(unsigned long) {}
#endif
