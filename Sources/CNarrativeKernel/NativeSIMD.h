// Standard 128-bit SIMD operations used by the shared inference loop.
// ARM and Intel may group dot-product lanes differently. Only their integer
// sum is used, and all intermediates fit signed 32 bits.
#pragma once
#if defined(__aarch64__)
#include <arm_neon.h>
typedef int32x4_t v128_t;
#define wasm_v128_load(p) (vec)vld1q_u8((const uint8_t *)(p))
#define wasm_v128_store(p,x) vst1q_u8((uint8_t*)(p),(uint8x16_t)(x))
#define wasm_f32x4_add(a,b) (vec)vaddq_f32((float32x4_t)(a),(float32x4_t)(b))
#define wasm_f32x4_mul(a,b) (vec)vmulq_f32((float32x4_t)(a),(float32x4_t)(b))
#define wasm_f32x4_splat(x) (vec)vdupq_n_f32(x)
#define wasm_f32x4_abs(x) (vec)vabsq_f32((float32x4_t)(x))
#define wasm_f32x4_pmax(a,b) (vec)vmaxq_f32((float32x4_t)(a),(float32x4_t)(b))
#define wasm_f32x4_nearest(x) (vec)vrndnq_f32((float32x4_t)(x))
#define wasm_f32x4_extract_lane(x,i) vgetq_lane_f32((float32x4_t)(x),i)
#define wasm_i32x4_shuffle(a,b,i,j,k,l) __builtin_shufflevector(a,b,i,j,k,l)
#define wasm_i32x4_add vaddq_s32
#define wasm_i32x4_splat vdupq_n_s32
#define wasm_i32x4_extract_lane vgetq_lane_s32
#define wasm_i32x4_trunc_sat_f32x4(x) vcvtq_s32_f32((float32x4_t)(x))
#define wasm_i16x8_narrow_i32x4(a,b) (vec)vcombine_s16(vqmovn_s32(a),vqmovn_s32(b))
#define wasm_i16x8_splat(a) (vec)vdupq_n_s16(a)
#define wasm_i16x8_mul(a,b) (vec)vmulq_s16((int16x8_t)(a),(int16x8_t)(b))
#define wasm_i16x8_extend_low_i8x16(a) (vec)vmovl_s8(vget_low_s8((int8x16_t)(a)))
#define wasm_i16x8_extend_high_i8x16(a) (vec)vmovl_high_s8((int8x16_t)(a))
#define wasm_i8x16_splat(a) (vec)vdupq_n_s8(a)
#define wasm_i8x16_sub(a,b) (vec)vsubq_s8((int8x16_t)(a),(int8x16_t)(b))
#define wasm_v128_and vandq_s32
#define wasm_v128_or vorrq_s32
#define wasm_i16x8_shl(a,b) (vec)vshlq_n_s16((int16x8_t)(a),b)
#define wasm_u16x8_shr(a,b) (vec)((uint16x8_t)(a) >> (b))
static inline int32x4_t wasm_i32x4_dot_i16x8(int32x4_t x,int32x4_t y) {
    int16x8_t a=(int16x8_t)x,b=(int16x8_t)y;
    return vmlal_high_s16(vmull_s16(vget_low_s16(a),vget_low_s16(b)),a,b);
}
#elif defined(__x86_64__)
#include <emmintrin.h>
typedef __m128i v128_t;
#define wasm_v128_load(p) _mm_loadu_si128((const __m128i*)(p))
#define wasm_v128_store(p,x) _mm_storeu_si128((__m128i*)(p),(x))
#define wasm_f32x4_add(a,b) (vec)_mm_add_ps((__m128)(a),(__m128)(b))
#define wasm_f32x4_mul(a,b) (vec)_mm_mul_ps((__m128)(a),(__m128)(b))
#define wasm_f32x4_splat(x) (vec)_mm_set1_ps(x)
#define wasm_f32x4_abs(x) _mm_and_si128((x),_mm_set1_epi32(0x7fffffff))
#define wasm_f32x4_pmax(a,b) (vec)_mm_max_ps((__m128)(a),(__m128)(b))
#define wasm_f32x4_nearest(x) (x)
#define wasm_f32x4_extract_lane(x,i) (((__m128)(x))[i])
#define wasm_i32x4_shuffle(a,b,i,j,k,l) _mm_shuffle_epi32((a),_MM_SHUFFLE(l,k,j,i))
#define wasm_i32x4_add _mm_add_epi32
#define wasm_i32x4_splat _mm_set1_epi32
#define wasm_i32x4_extract_lane(x,i) (((int __attribute__((vector_size(16))))(x))[i])
#define wasm_i32x4_trunc_sat_f32x4(x) _mm_cvtps_epi32((__m128)(x))
#define wasm_i16x8_narrow_i32x4 _mm_packs_epi32
#define wasm_i16x8_splat _mm_set1_epi16
#define wasm_i16x8_mul _mm_mullo_epi16
#define wasm_i16x8_extend_low_i8x16(a) _mm_srai_epi16(_mm_unpacklo_epi8(a,a),8)
#define wasm_i16x8_extend_high_i8x16(a) _mm_srai_epi16(_mm_unpackhi_epi8(a,a),8)
#define wasm_i8x16_splat _mm_set1_epi8
#define wasm_i8x16_sub _mm_sub_epi8
#define wasm_v128_and _mm_and_si128
#define wasm_v128_or _mm_or_si128
#define wasm_i16x8_shl _mm_slli_epi16
#define wasm_u16x8_shr _mm_srli_epi16
#define wasm_i32x4_dot_i16x8 _mm_madd_epi16
#else
#error Unsupported native architecture
#endif
