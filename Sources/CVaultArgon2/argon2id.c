#include "include/bymyself_argon2.h"
#include "Monocypher/monocypher.h"

void bymyself_argon2id(uint8_t *output, void *workspace,
                       const uint8_t *password, uint32_t password_length,
                       const uint8_t *salt)
{
    const crypto_argon2_config config = {
        .algorithm = CRYPTO_ARGON2_ID,
        .nb_blocks = BYMYSELF_ARGON2_WORKSPACE_BYTES / 1024u,
        .nb_passes = 3,
        .nb_lanes = 4,
    };
    const crypto_argon2_inputs inputs = {
        .pass = password,
        .salt = salt,
        .pass_size = password_length,
        .salt_size = BYMYSELF_ARGON2_SALT_BYTES,
    };
    crypto_argon2(output, BYMYSELF_ARGON2_OUTPUT_BYTES, workspace, config, inputs,
                  crypto_argon2_no_extras);
}
