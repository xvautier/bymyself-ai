// Single Qwen2.5 1.5B forward pass for native macOS and freestanding wasm32.
// The host validates GGUF names, dimensions and metadata before registration.
#define __STDC_WANT_LIB_EXT1__ 1
#include <stddef.h>
#include <stdint.h>
#ifdef __wasm__
#include <wasm_simd128.h>
typedef struct BMNarrative BMNarrative;
#else
#include "include/CNarrativeKernel.h"
#include "NativeSIMD.h"
#include <dispatch/dispatch.h>
#include <stdlib.h>
#include <string.h>
#endif

#pragma clang fp contract(off)
typedef v128_t vec;
enum { D=1536, H=8960, L=28, HEADS=12, WIDTH=128, KV=256, BATCH=16,
       MAX_CTX=2048, MAX_VOCAB=152064, F32=0, Q4K=12, Q6K=14 };
enum { ATTN_NORM, Q, QB, K, KB, V, VB, PROJ, FFN_NORM, GATE, UP, DOWN, SLOTS };
typedef struct { const uint8_t *data; int type; } Tensor;
typedef struct { vec x[32]; int16_t sums[8]; float d; } Activation;

struct BMNarrative {
    Tensor global[3], layers[L][SLOTS];

    float states[BATCH*D], normalized[BATCH*D], queries[BATCH*D];
    float keys[BATCH*KV], values[BATCH*KV], attended[BATCH*D], result[BATCH*D];
    float gate[BATCH*H], up[BATCH*H], scores[MAX_CTX], output[MAX_VOCAB];
    float cosine[MAX_CTX][WIDTH/2], sine[MAX_CTX][WIDTH/2], half_table[65536];
    float *key_cache, *value_cache;
    int ctx, vocab, position, count, layer, valid;
    const uint8_t *weights;
    uint32_t payload_bytes;
#ifndef __wasm__
    int reduced_cpu;
#endif
    Activation acts[H/256][BATCH];
};

// Precompute binary16 scale values and NeoX split-half RoPE angles. The table
// uses double precision angle addition, with a geometric step of 1e6^(-1/64).
static void tables(BMNarrative *model) {
    for (unsigned h=0; h<65536; ++h) {
        uint32_t e=(h>>10)&31, m=h&1023;
        union { uint32_t u; float f; } bits={.u=((e+112)<<23) | (m<<13)};
        float value=e==0 ? m*0x1p-24f : (e==31 ? 0 : bits.f);
        model->half_table[h]=(h&32768) ? -value : value;
    }
    double angle=1;
    for (int j=0; j<WIDTH/2; ++j, angle*=0.8058421877614819) {
        double c=1, s=angle, ct=1, st=angle;
        for (int i=2; i<=18; i+=2) {
            ct*=-angle*angle/((i-1)*i);
            st*=-angle*angle/(i*(i+1));
            c+=ct;
            s+=st;
        }
        double u=1, v=0;
        for (int p=0; p<model->ctx; ++p) {
            model->cosine[p][j]=(float)u;
            model->sine[p][j]=(float)v;
            double next=u*c-v*s;
            v=v*c+u*s;
            u=next;
        }
    }
}

static unsigned block_size(int type) { return type==Q4K ? 144 : 210; }

// Global slots: embeddings, final RMS weights, optional untied output matrix.
// Per-layer order follows the SLOTS enumeration. Bias and norm vectors use F32.
int bm_narrative_tensor(BMNarrative *model, int index, int slot, uint32_t address, int type) {
    if (!model || !model->weights || (address&3) || index< -1 || index>=L ||
        slot<0 || slot>=(index<0 ? 3 : SLOTS)) return 0;
    int vector, elements;
    Tensor *dest;
    if (index<0) {
        dest=model->global+slot;
        vector=slot==1;
        elements=vector ? D : model->vocab*D;
    } else {
        static const int sizes[SLOTS]={D,D*D,D,D*KV,KV,D*KV,KV,D*D,D,D*H,D*H,D*H};
        dest=model->layers[index]+slot;
        elements=sizes[slot];
        vector=elements<=D;
    }
    if (vector ? type!=F32 : (type!=Q4K && type!=Q6K)) return 0;
    uint32_t bytes=vector ? elements*sizeof(float) : (elements/256)*block_size(type);
    uint32_t capacity=model->payload_bytes;
    if (address>capacity || bytes>capacity-address) return 0;
    dest->data=model->weights+address;
    dest->type=type;
    model->valid=model->count=0;
    return 1;
}

static inline float fsum(vec x) {
    vec y=wasm_f32x4_add(x,wasm_i32x4_shuffle(x,x,2,3,0,1));
    return wasm_f32x4_extract_lane(y,0)+wasm_f32x4_extract_lane(y,1);
}
static inline int isum(vec x) {
    vec y=wasm_i32x4_add(x,wasm_i32x4_shuffle(x,x,2,3,0,1));
    return wasm_i32x4_extract_lane(y,0)+wasm_i32x4_extract_lane(y,1);
}
static inline float half(const BMNarrative *model, const uint8_t *p) { return model->half_table[p[0]|(p[1]<<8)]; }
static inline float exponential(float x) {
    // Never convert an untrusted nonfinite model value to an integer.
    if (!(x> -80)) return 0;
    if (x>80) x=80;
    float n=__builtin_nearbyintf(x*1.442695041f);
    float r=x-n*0.693147181f;
    union { uint32_t u; float f; } pow2={.u=(uint32_t)((int)n+127)<<23};
    return pow2.f*(1+r*(1+r*(0.5f+r*(1.f/6+r*(1.f/24+r*(1.f/120+r/720))))));
}

// Quantize activations once per group of 256. Scaled weight integers fit in
// signed 16 bits, so the standard SIMD i16x8 dot product handles both formats.
static void quantize(BMNarrative *model, const float *src, int width, int batch) {
    for (int b=0; b<batch; ++b)
        for (int k=0; k<width/256; ++k,src+=256) {
            Activation *a=&model->acts[k][b];
            vec max=wasm_f32x4_splat(0);
            for (int i=0; i<256; i+=4)
                max=wasm_f32x4_pmax(max,wasm_f32x4_abs(wasm_v128_load(src+i)));
            max=wasm_f32x4_pmax(max,wasm_i32x4_shuffle(max,max,2,3,0,1));
            max=wasm_f32x4_pmax(max,wasm_i32x4_shuffle(max,max,1,0,3,2));
            float peak=wasm_f32x4_extract_lane(max,0);
            a->d=peak/127.f;
            vec scale=wasm_f32x4_splat(peak>0 ? 127.f/peak : 0);
            #pragma clang loop unroll(full)
            for (int g=0; g<8; ++g) {
                vec sum=wasm_i32x4_splat(0);
                for (int j=0; j<4; ++j) {
                    const float *p=src+32*g+8*j;
                    vec u=wasm_i32x4_trunc_sat_f32x4(wasm_f32x4_nearest(wasm_f32x4_mul(scale,wasm_v128_load(p))));
                    vec v=wasm_i32x4_trunc_sat_f32x4(wasm_f32x4_nearest(wasm_f32x4_mul(scale,wasm_v128_load(p+4))));
                    a->x[4*g+j]=wasm_i16x8_narrow_i32x4(u,v);
                    sum=wasm_i32x4_add(sum,wasm_i32x4_add(u,v));
                }
                a->sums[g]=isum(sum);
            }
        }
}

typedef struct { vec w[32]; int16_t mins[8]; float d, dm; } Block;
static inline void scaled16(vec bytes, int scale, vec *w) {
    vec m=wasm_i16x8_splat(scale);
    w[0]=wasm_i16x8_mul(wasm_i16x8_extend_low_i8x16(bytes),m);
    w[1]=wasm_i16x8_mul(wasm_i16x8_extend_high_i8x16(bytes),m);
}

// Q4_K packs two 32-element groups into each run of nibbles. Eight
// multipliers and eight minimums share twelve bytes of 6-bit coefficients.
static inline void unpack4(const BMNarrative *model, const uint8_t *p, Block *block) {
    block->d=half(model,p);
    block->dm=half(model,p+2);
    const uint8_t *s=p+4;
    const vec mask=wasm_i8x16_splat(15);
    #pragma clang loop unroll(full)
    for (int g=0; g<8; ++g) {
        int scale=g<4 ? (s[g]&63) : ((s[g+4]&15)|((s[g-4]>>6)<<4));
        block->mins[g]=g<4 ? (s[g+4]&63) : ((s[g+4]>>4)|((s[g]>>6)<<4));
        for (int j=0; j<2; ++j) {
            vec code=wasm_v128_load(p+16+(g/2)*32+j*16);
            if (g&1) code=wasm_u16x8_shr(code,4);
            scaled16(wasm_v128_and(code,mask),scale,block->w+4*g+2*j);
        }
    }
}

// Q6_K interleaves groups of 32 low nibbles with two upper bits stored
// separately. Its signed scale changes every 16 weights.
static inline void unpack6(const BMNarrative *model, const uint8_t *p, Block *block) {
    block->d=half(model,p+208);
    block->dm=0;
    const int8_t *scales=(const int8_t *)(p+192);
    #pragma clang loop unroll(full)
    for (int g=0; g<8; ++g) {
        for (int j=0; j<2; ++j) {
            vec lo=wasm_v128_load(p+(g/4)*64+(g&1)*32+j*16);
            vec hi=wasm_v128_load(p+128+(g/4)*32+j*16);
            if (g&2) lo=wasm_u16x8_shr(lo,4);
            hi=wasm_u16x8_shr(hi,(g&3)*2);
            vec bits=wasm_v128_or(wasm_v128_and(lo,wasm_i8x16_splat(15)),
                wasm_i16x8_shl(wasm_v128_and(hi,wasm_i8x16_splat(3)),4));
            scaled16(wasm_i8x16_sub(bits,wasm_i8x16_splat(32)),scales[g*2+j],block->w+4*g+2*j);
        }
    }
}

static void embed(const BMNarrative *model,int token, float *dest) {
    const Tensor t=model->global[0];
    const uint8_t *p=t.data+token*(D/256)*block_size(t.type);
    Block block;
    for (int k=0; k<D/256; ++k,p+=block_size(t.type)) {
        if (t.type==Q4K) unpack4(model,p,&block); else unpack6(model,p,&block);
        for (int i=0; i<32; ++i) {
            int16_t w[8];
            wasm_v128_store(w,block.w[i]);
            float bias=t.type==Q4K ? block.dm*block.mins[i/4] : 0;
            for (int j=0; j<8; ++j) *dest++=block.d*w[j]-bias;
        }
    }
}

static inline int dot256(const vec *x, const vec *w) {
    vec a=wasm_i32x4_splat(0), b=a, c=a, d=a;
    #pragma clang loop unroll(full)
    for (int j=0; j<32; j+=4) {
        a=wasm_i32x4_add(a,wasm_i32x4_dot_i16x8(x[j],w[j]));
        b=wasm_i32x4_add(b,wasm_i32x4_dot_i16x8(x[j+1],w[j+1]));
        c=wasm_i32x4_add(c,wasm_i32x4_dot_i16x8(x[j+2],w[j+2]));
        d=wasm_i32x4_add(d,wasm_i32x4_dot_i16x8(x[j+3],w[j+3]));
    }
    return isum(wasm_i32x4_add(wasm_i32x4_add(a,b),wasm_i32x4_add(c,d)));
}

// Decode each row once for the whole prompt batch.
typedef struct {
    const BMNarrative *model;
    Tensor t;
    int in;
    float *out;
    int rows;
    const float *bias;
    int batch, groups;
} LinearJob;
static void linear_rows(void *ptr, size_t group);
static void linear(BMNarrative *model,Tensor t, const float *x, int in, float *out, int rows, const float *bias, int batch) {
    quantize(model,x,in,batch);
    LinearJob job={model,t,in,out,rows,bias,batch,1};
#ifdef __wasm__
    linear_rows(&job,0);
#else
    // Synchronous CPU work only. Each worker owns a disjoint set of output
    // rows. No task can retain the job or its inputs past this call.
    // Limit only the number of independent row partitions. Accumulation
    // order within every output element stays identical in both modes.
    job.groups=model->reduced_cpu ? 2 : (batch>1 ? 32 : 8);
    dispatch_apply_f(job.groups,DISPATCH_APPLY_AUTO,&job,linear_rows);
#endif
}

static void linear_rows(void *ptr, size_t group) {
    const LinearJob *j=ptr;
    const BMNarrative *model=j->model;
    Tensor t=j->t;
    int in=j->in, rows=j->rows, batch=j->batch;
    float *out=j->out;
    const float *bias=j->bias;
    // Dispatch assigns indices 0...31 at most, and rows never exceeds MAX_VOCAB.
    int index=(int)group;
    int first=index*rows/j->groups, end=(index+1)*rows/j->groups;
    const uint8_t *p=t.data+first*(in/256)*block_size(t.type);
    for (int row=first; row<end; ++row) {
        float acc[BATCH];
        for (int b=0; b<batch; ++b) acc[b]=bias ? bias[row] : 0;
        for (int k=0; k<in/256; ++k,p+=block_size(t.type)) {
            Block block;
            if (t.type==Q4K) unpack4(model,p,&block); else unpack6(model,p,&block);
            for (int b=0; b<batch; ++b) {
                const Activation *a=&model->acts[k][b];
                float value=block.d*dot256(a->x,block.w);
                if (t.type==Q4K)
                    value-=block.dm*isum(wasm_i32x4_dot_i16x8(wasm_v128_load(a->sums),wasm_v128_load(block.mins)));
                acc[b]+=value*a->d;
            }
        }
        for (int b=0; b<batch; ++b) out[b*rows+row]=acc[b];
    }
}

static inline float dot(const float *a,const float *b,int n) {
    vec sum=wasm_f32x4_splat(0);
    for (int i=0;i<n;i+=4)
        sum=wasm_f32x4_add(sum,wasm_f32x4_mul(wasm_v128_load(a+i),wasm_v128_load(b+i)));
    return fsum(sum);
}

static void rms(const float *src, const float *weight, float *dst) {
    float scale=1.f/__builtin_sqrtf(dot(src,src,D)/D+1.e-6f);
    for (int j=0;j<D;++j) dst[j]=src[j]*scale*weight[j];
}

static void rotate(const BMNarrative *model,float *x, int n, int p) {
    for (int h=0;h<n;h+=WIDTH)
        for(int j=0;j<WIDTH/2;++j) {
            float u=x[h+j],v=x[h+j+WIDTH/2];
            x[h+j]=u*model->cosine[p][j]-v*model->sine[p][j];
            x[h+j+WIDTH/2]=u*model->sine[p][j]+v*model->cosine[p][j];
        }
}

static void attention(BMNarrative *model,int b) {
    int p=model->position+b;
    float *kc=model->key_cache+model->ctx*KV*model->layer;
    float *vc=model->value_cache+model->ctx*KV*model->layer;
    rotate(model,model->queries+b*D,D,p);
    rotate(model,model->keys+b*KV,KV,p);
    for(int j=0;j<KV;++j) {
        kc[p*KV+j]=model->keys[b*KV+j];
        vc[p*KV+j]=model->values[b*KV+j];
    }
    for (int h=0;h<HEADS;++h) {
        int offset=h/(D/KV)*WIDTH;
        float maximum=-__builtin_inff();
        const float *q=model->queries+b*D+h*WIDTH;
        for (int t=0;t<=p;++t) {
            float s=dot(q,kc+t*KV+offset,WIDTH)*0.08838834764831845f;
            model->scores[t]=s;
            if(s>maximum) maximum=s;
        }
        float sum=0;
        for (int t=0;t<=p;++t) {
            model->scores[t]=exponential(model->scores[t]-maximum);
            sum+=model->scores[t];
        }
        float *y=model->attended+b*D+h*WIDTH;
        for (int j=0;j<WIDTH;j+=4) wasm_v128_store(y+j,wasm_f32x4_splat(0));
        for (int t=0;t<=p;++t) {
            const float *v=vc+t*KV+offset;
            vec weight=wasm_f32x4_splat(model->scores[t]/sum);
            for (int j=0;j<WIDTH;j+=4)
                wasm_v128_store(y+j,wasm_f32x4_add(wasm_v128_load(y+j),wasm_f32x4_mul(weight,wasm_v128_load(v+j))));
        }
    }
}

int bm_narrative_begin(BMNarrative *model,int pos,int batch,const int32_t *ids) {
    if(!model || !ids) return -1;
    model->count=0;
    if (!model->weights || !model->global[0].data || !model->global[1].data) return -1;
    if (pos<0 || pos>model->valid || batch<1 || batch>BATCH || batch>model->ctx-pos) return -2;
    for (int i=0;i<L;++i)
        for (int j=0;j<SLOTS;++j) if(!model->layers[i][j].data) return -1;
    for (int i=0;i<batch;++i) if (ids[i]<0 || ids[i]>=model->vocab) return -3;
    model->position=model->valid=pos;
    model->count=batch;
    model->layer=0;
    for(int i=0;i<batch;++i) embed(model,ids[i],model->states+i*D);
    return 1;
}

// One layer at a time allows cancellation during prompt processing.
int bm_narrative_step(BMNarrative *model) {
    if (!model || !model->count || model->layer>=L) return -4;
    Tensor *t=model->layers[model->layer];
    for (int i=0;i<model->count;++i)
        rms(model->states+i*D,(const float *)t[ATTN_NORM].data,model->normalized+i*D);
    linear(model,t[Q],model->normalized,D,model->queries,D,(const float *)t[QB].data,model->count);
    linear(model,t[K],model->normalized,D,model->keys,KV,(const float *)t[KB].data,model->count);
    linear(model,t[V],model->normalized,D,model->values,KV,(const float *)t[VB].data,model->count);
    for (int i=0;i<model->count;++i) attention(model,i);
    linear(model,t[PROJ],model->attended,D,model->result,D,0,model->count);
    for(int i=0;i<model->count*D;++i) model->states[i]+=model->result[i];
    for(int i=0;i<model->count;++i) rms(model->states+i*D,(const float *)t[FFN_NORM].data,model->normalized+i*D);
    linear(model,t[GATE],model->normalized,D,model->gate,H,0,model->count);
    linear(model,t[UP],model->normalized,D,model->up,H,0,model->count);
    for(int i=0;i<model->count*H;++i) model->gate[i]=model->gate[i]*model->up[i]/(1+exponential(-model->gate[i]));
    linear(model,t[DOWN],model->gate,H,model->result,D,0,model->count);
    for(int i=0;i<model->count*D;++i) model->states[i]+=model->result[i];
    ++model->layer;
    return L-model->layer;
}

int bm_narrative_finish(BMNarrative *model,int select) {
    if(!model || !model->count || model->layer!=L) return -4;
    model->valid=model->position+model->count;
    int last=model->count-1;
    model->count=0;
    if(!select) return 0;
    rms(model->states+last*D,(const float *)model->global[1].data,model->normalized);
    linear(model,model->global[2].data ? model->global[2] : model->global[0],model->normalized,D,model->output,model->vocab,0,1);
    int best=0;
    for(int i=0;i<model->vocab;++i) {
        if(!__builtin_isfinite(model->output[i])) return -5;
        if(model->output[i]>model->output[best]) best=i;
    }
    return best;
}

static int supported(int size,int capacity) {
    return size>0 && size<=MAX_VOCAB && capacity>0 && capacity<=MAX_CTX;
}

#ifdef __wasm__
// The web host grows memory for the tensor section only after init. Both caches
// and the fixed scratch buffers are below base, and inference never grows memory.
#define API(name) __attribute__((export_name(#name)))
static BMNarrative session;
static int32_t tokens[BATCH];
extern unsigned char __heap_base;
API(input) uint32_t input(void) { return (uint32_t)tokens; }
API(logits) uint32_t logits(void) { return (uint32_t)session.output; }
API(base) uint32_t base(void) { return (uint32_t)session.weights; }

API(init) int init(int dim, int hidden, int blocks, int heads, int kv_heads, int size, int capacity) {
    session.valid=session.count=0;
    session.weights=0;
    if (dim!=D || hidden!=H || blocks!=L || heads!=HEADS || kv_heads!=KV/WIDTH ||
        !supported(size,capacity)) return 0;
    uint32_t start=((uint32_t)&__heap_base+63u)&~63u;
    uint32_t bytes=capacity*L*KV*sizeof(float);
    uint32_t end=(start+2*bytes+65535u)&~65535u;
    uint32_t pages=__builtin_wasm_memory_size(0);
    if (end/65536>pages && __builtin_wasm_memory_grow(0,end/65536-pages)==(uint32_t)-1) return 0;
    session.ctx=capacity;
    session.vocab=size;
    session.key_cache=(float *)start;
    session.value_cache=(float *)(start+bytes);
    session.weights=(const uint8_t *)end;
    for (int g=0; g<3; ++g) session.global[g].data=0;
    for (int i=0; i<L; ++i)
        for (int j=0; j<SLOTS; ++j) session.layers[i][j].data=0;
    tables(&session);
    return 1;
}

API(tensor) int tensor(int index, int slot, uint32_t address, int type) {
    if(address<base()) return 0;
    session.payload_bytes=__builtin_wasm_memory_size(0)*65536u-base();
    return bm_narrative_tensor(&session,index,slot,address-base(),type);
}
API(begin) int begin(int pos,int batch) { return bm_narrative_begin(&session,pos,batch,tokens); }
API(step) int step(void) { return bm_narrative_step(&session); }
API(finish) int finish(int select) { return bm_narrative_finish(&session,select); }
API(run) int run(int pos,int batch,int select) {
    int status=begin(pos,batch);
    while(status>0) status=step();
    return status<0 ? status : finish(select);
}
#else

static size_t allocation_size(int capacity) {
    return sizeof(BMNarrative)+2*capacity*L*KV*sizeof(float);
}

BMNarrative *bm_narrative_create(const void *payload, size_t bytes, int vocab, int context) {
    if (!payload || ((uintptr_t)payload&3) || !bytes || bytes>UINT32_MAX || !supported(vocab,context)) return NULL;
    BMNarrative *model=calloc(1,allocation_size(context));
    if (!model) return NULL;
    model->ctx=context;
    model->vocab=vocab;
    model->key_cache=(float *)(model+1);
    model->value_cache=model->key_cache+context*L*KV;
    model->weights=payload;
    model->payload_bytes=(uint32_t)bytes;
    tables(model);
    return model;
}

const float *bm_narrative_logits(BMNarrative *model) {
    return model ? model->output : NULL;
}

void bm_narrative_set_reduced_cpu(BMNarrative *model, int enabled) {
    if (model) model->reduced_cpu=enabled!=0;
}

void bm_narrative_destroy(BMNarrative *model) {
    if (!model) return;
    size_t size=allocation_size(model->ctx);
    memset_s(model,size,0,size);
    free(model);
}
#endif
