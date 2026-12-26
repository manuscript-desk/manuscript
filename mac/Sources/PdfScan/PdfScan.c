#include "PdfScan.h"

size_t ms_pdf_string(const uint8_t *bytes, size_t length) {
    size_t digits = 0, padding = 0;
    unsigned last = 0;
    for (size_t i = 0; i < length;) {
        unsigned c = bytes[i++];
        if (c == '"') return digits > 0 && (digits + padding) % 4 == 0 &&
            !(padding == 1 && (last & 3)) && !(padding == 2 && (last & 15)) ? i : 0;
        if (c == '\\') {
            if (i == length) return 0;
            c = bytes[i++];
            if (c == 'u') {
                if (length - i < 4) return 0;
                c = 0;
                for (unsigned j = 0; j < 4; j++) {
                    unsigned h = bytes[i++];
                    if (h >= '0' && h <= '9') h -= '0';
                    else if ((h | 32) >= 'a' && (h | 32) <= 'f') h = (h | 32) - 'a' + 10;
                    else return 0;
                    c = c * 16 + h;
                }
            } else if (c != '/') return 0;
        }
        if (c == '=') {
            if (++padding > 2) return 0;
        } else {
            if (padding || !((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') ||
                             (c >= '0' && c <= '9') || c == '+' || c == '/')) return 0;
            last = c >= 'A' && c <= 'Z' ? c - 'A' : c >= 'a' && c <= 'z' ? c - 'a' + 26 :
                   c >= '0' && c <= '9' ? c - '0' + 52 : c == '+' ? 62 : 63;
            digits++;
        }
    }
    return 0;
}
