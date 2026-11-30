#ifndef BYMYSELF_ARGON2_H
#define BYMYSELF_ARGON2_H

#include <stdint.h>

#define BYMYSELF_ARGON2_WORKSPACE_BYTES 67108864u
#define BYMYSELF_ARGON2_OUTPUT_BYTES 32u
#define BYMYSELF_ARGON2_SALT_BYTES 16u

// The caller supplies an 8-byte-aligned workspace and buffers of the sizes above.
void bymyself_argon2id(uint8_t *output, void *workspace,
                       const uint8_t *password, uint32_t password_length,
                       const uint8_t *salt);

#endif
