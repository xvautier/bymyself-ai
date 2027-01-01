#ifndef BYMYSELF_NARRATIVE_KERNEL_H
#define BYMYSELF_NARRATIVE_KERNEL_H

#include <stddef.h>
#include <stdint.h>

typedef struct BMNarrative BMNarrative;

// Each session is independent. Serialize calls on one handle. The caller keeps
// the aligned GGUF tensor payload alive and immutable until destroy returns.
BMNarrative *bm_narrative_create(const void *payload, size_t bytes, int vocab, int context);
void bm_narrative_destroy(BMNarrative *model);

// Native classification only. Call on the model's serial owner between
// messages. Nonzero bounds each matrix product to two disjoint row jobs.
void bm_narrative_set_reduced_cpu(BMNarrative *model, int enabled);

// Register a tensor by its byte offset relative to the start of the payload.
// Returns 1 on success, 0 for an invalid index, type, alignment or range.
int bm_narrative_tensor(BMNarrative *model, int layer, int slot, uint32_t offset, int type);

// begin reads count token IDs immediately and returns 1. Each step completes
// one layer and returns the number remaining. finish returns the argmax token
// if select is nonzero or 0 for prompt-only processing. Negative codes denote
// errors. A new begin at position 0 discards the previous sequence.
int bm_narrative_begin(BMNarrative *model, int pos, int count, const int32_t *ids);
int bm_narrative_step(BMNarrative *model);
int bm_narrative_finish(BMNarrative *model, int select);
const float *bm_narrative_logits(BMNarrative *model);

#endif
