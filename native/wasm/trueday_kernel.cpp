// TrueDay Phase 0.8 — Freestanding C++17 WebAssembly Compute Kernel
// Zero STL, zero libm, zero exceptions, zero RTTI, zero external imports.
// Compiled by native/wasm/build.sh -> client/public/wasm/trueday_kernel.wasm

#include <stdint.h>

namespace {

// --- World constants matching shared/config.ts ---
constexpr float PLANET_RADIUS_M = 2000.0f;
constexpr int32_t PLANET_SEED = 20261226;
constexpr float TOWN_CHARTER_RADIUS_M = 85.0f;
constexpr float SPRING_RADIUS_M = 16.0f;
constexpr float PI_F = 3.14159265358979323846f;
constexpr float TWO_PI_F = 6.28318530717958647692f;
constexpr float HALF_PI_F = 1.57079632679489661923f;

// --- Fixed zero-GC .bss arena (< 1.0 MB, safely inside 2 MB initial linear memory) ---
// Layout (managed by client/wasmBridge.ts):
//   Terrain patch max 96x96 -> 9,409 verts -> ~414 KB (pos + norm + col + uv)
//   Procedural noise max 256x256 RGBA8 -> 256 KB
//   Entity smoothing max 256 entities -> 8 KB
//   Total reserved arena: 1,048,576 bytes (1 MiB)
constexpr int32_t ARENA_BYTES = 1048576;
alignas(16) uint8_t g_arena[ARENA_BYTES];

// --- Freestanding math helpers (no libm / no imports) ---
inline float td_abs(float x) { return x < 0.0f ? -x : x; }
inline float td_min(float a, float b) { return a < b ? a : b; }
inline float td_max(float a, float b) { return a > b ? a : b; }
inline float td_clamp(float x, float lo, float hi) { return td_min(hi, td_max(lo, x)); }
inline float td_lerp(float a, float b, float t) { return a + (b - a) * t; }
inline float td_fade(float t) { return t * t * (3.0f - 2.0f * t); }

inline float td_sqrt(float x) {
  return x <= 0.0f ? 0.0f : __builtin_sqrtf(x);
}

inline float td_floor(float x) {
  return __builtin_floorf(x);
}

inline float td_hypot2(float a, float b) {
  return td_sqrt(a * a + b * b);
}

// Fast range-reduced exp(x) accurate for smoothing rates (x <= 0 or small positive)
inline float td_exp(float x) {
  if (x < -20.0f) return 0.0f;
  if (x > 20.0f) return 485165195.0f;
  // exp(x) = exp(x / 16)^16 using degree-5 Taylor inside small range
  float u = x * 0.0625f;
  float r = 1.0f + u * (1.0f + u * (0.5f + u * (0.16666667f + u * (0.041666668f + u * 0.0083333338f))));
  r *= r; // ^2
  r *= r; // ^4
  r *= r; // ^8
  r *= r; // ^16
  return r;
}

// Accurate atan(z) for |z| <= 1 using minimax polynomial (max error < 1e-6 rad)
inline float td_atan_unit(float z) {
  const float z2 = z * z;
  return z * (0.99997726f + z2 * (-0.33262347f + z2 * (0.19354346f + z2 * (-0.11643287f + z2 * (0.05265332f - 0.01172120f * z2)))));
}

inline float td_atan2(float y, float x) {
  if (x == 0.0f) {
    if (y > 0.0f) return HALF_PI_F;
    if (y < 0.0f) return -HALF_PI_F;
    return 0.0f;
  }
  const float abs_y = td_abs(y);
  const float abs_x = td_abs(x);
  if (abs_x >= abs_y) {
    float a = td_atan_unit(y / x);
    if (x < 0.0f) a += (y >= 0.0f ? PI_F : -PI_F);
    return a;
  } else {
    float a = td_atan_unit(x / y);
    return (y >= 0.0f ? HALF_PI_F : -HALF_PI_F) - a;
  }
}

// Pole-safe acos(x) via 2 * atan2(sqrt(1-x), sqrt(1+x))
// Accurate to sub-millimeter at dot -> 1.0 (Founders' Town sits at +Y pole).
inline float td_acos(float x) {
  const float c = td_clamp(x, -1.0f, 1.0f);
  const float om = 1.0f - c;
  if (om <= 1e-6f) {
    // Small-angle Taylor: acos(1 - d) ≈ sqrt(2d) * (1 + d/12)
    return td_sqrt(2.0f * om) * (1.0f + om * 0.083333336f);
  }
  return 2.0f * td_atan2(td_sqrt(om), td_sqrt(1.0f + c));
}

struct Vec3 {
  float x, y, z;
};

inline Vec3 normalize3(float x, float y, float z) {
  const float len = td_sqrt(x * x + y * y + z * z);
  if (len <= 1e-12f) return {0.0f, 1.0f, 0.0f};
  const float inv = 1.0f / len;
  return {x * inv, y * inv, z * inv};
}

// Pre-normalized landmark anchor directions matching shared/terrain.ts
inline Vec3 town_center_dir() { return {0.0f, 1.0f, 0.0f}; }
inline Vec3 spring_center_dir() {
  return normalize3(38.0f / PLANET_RADIUS_M, 1.0f, -44.0f / PLANET_RADIUS_M);
}
inline Vec3 peak_center_dir() {
  return normalize3(240.0f / PLANET_RADIUS_M, 1.0f, 95.0f / PLANET_RADIUS_M);
}

// Exact hash matching JS IEEE-754 double arithmetic before `| 0` truncation
inline float hash3(int32_t ix, int32_t iy, int32_t iz, int32_t seed) {
  const double sum = static_cast<double>(ix) * 374761393.0
                   + static_cast<double>(iy) * 668265263.0
                   + static_cast<double>(iz) * 2147483647.0
                   + static_cast<double>(seed) * 1597334677.0;
  int32_t h = static_cast<int32_t>(static_cast<int64_t>(sum));
  const double m = static_cast<double>(h ^ (h >> 13)) * 1274126177.0;
  h = static_cast<int32_t>(static_cast<int64_t>(m));
  const uint32_t u = static_cast<uint32_t>(h ^ (h >> 16));
  return static_cast<float>(static_cast<double>(u) / 4294967296.0);
}

inline float value_noise_3d(float x, float y, float z, int32_t seed) {
  const float fx0 = td_floor(x);
  const float fy0 = td_floor(y);
  const float fz0 = td_floor(z);
  const int32_t ix = static_cast<int32_t>(fx0);
  const int32_t iy = static_cast<int32_t>(fy0);
  const int32_t iz = static_cast<int32_t>(fz0);
  const float fx = td_fade(x - fx0);
  const float fy = td_fade(y - fy0);
  const float fz = td_fade(z - fz0);

  const float c000 = hash3(ix, iy, iz, seed);
  const float c100 = hash3(ix + 1, iy, iz, seed);
  const float c010 = hash3(ix, iy + 1, iz, seed);
  const float c110 = hash3(ix + 1, iy + 1, iz, seed);
  const float c001 = hash3(ix, iy, iz + 1, seed);
  const float c101 = hash3(ix + 1, iy, iz + 1, seed);
  const float c011 = hash3(ix, iy + 1, iz + 1, seed);
  const float c111 = hash3(ix + 1, iy + 1, iz + 1, seed);

  return td_lerp(
    td_lerp(td_lerp(c000, c100, fx), td_lerp(c010, c110, fx), fy),
    td_lerp(td_lerp(c001, c101, fx), td_lerp(c011, c111, fx), fy),
    fz
  );
}

inline float fbm_3d(float x, float y, float z, int32_t seed) {
  float sum = 0.0f;
  float amp = 0.5f;
  float freq = 1.0f;
  for (int i = 0; i < 4; ++i) {
    sum += amp * (value_noise_3d(x * freq, y * freq, z * freq, seed + i * 97) * 2.0f - 1.0f);
    freq *= 2.05f;
    amp *= 0.5f;
  }
  return sum;
}

inline float angular_dist_m(const Vec3& a, const Vec3& b) {
  const float dot = td_clamp(a.x * b.x + a.y * b.y + a.z * b.z, -1.0f, 1.0f);
  return td_acos(dot) * PLANET_RADIUS_M;
}

inline float sample_elevation_dir(const Vec3& d) {
  const float nBroad = fbm_3d(d.x * 3.2f, d.y * 3.2f, d.z * 3.2f, PLANET_SEED);
  const float nDetail = fbm_3d(d.x * 16.0f, d.y * 16.0f, d.z * 16.0f, PLANET_SEED + 777);
  const float rRaw = td_max(0.0f, fbm_3d(d.x * 6.5f, d.y * 6.5f, d.z * 6.5f, PLANET_SEED + 333));
  const float ridge = rRaw * rRaw;

  float elev = nBroad * 42.0f + nDetail * 5.5f + ridge * 95.0f;

  const float townDist = angular_dist_m(d, town_center_dir());
  if (townDist < TOWN_CHARTER_RADIUS_M * 1.45f) {
    const float t = td_clamp((townDist - TOWN_CHARTER_RADIUS_M * 0.55f) / (TOWN_CHARTER_RADIUS_M * 0.9f), 0.0f, 1.0f);
    elev = td_lerp(0.0f, elev, td_fade(t));
  }

  const float springDist = angular_dist_m(d, spring_center_dir());
  if (springDist < SPRING_RADIUS_M * 1.7f) {
    const float t = td_clamp(springDist / (SPRING_RADIUS_M * 1.7f), 0.0f, 1.0f);
    elev = td_lerp(-2.4f, elev, td_fade(t));
  }

  const float peakDist = angular_dist_m(d, peak_center_dir());
  if (peakDist < 170.0f) {
    const float t = 1.0f - peakDist / 170.0f;
    elev += t * t * 72.0f;
  }
  return elev;
}

// Biome IDs: 0=town, 1=spring, 2=meadow, 3=forest, 4=peaks
struct TerrainRes {
  float elevationM;
  float slope;
  float moisture;
  int32_t biome;
};

inline TerrainRes sample_terrain_dir(const Vec3& d) {
  const float elevationM = sample_elevation_dir(d);
  const float eps = 1.5f / PLANET_RADIUS_M;
  const float ex = sample_elevation_dir(normalize3(d.x + eps, d.y, d.z));
  const float ez = sample_elevation_dir(normalize3(d.x, d.y, d.z + eps));
  const float slope = td_min(2.0f, td_hypot2(ex - elevationM, ez - elevationM) / 1.5f);

  const float townDist = angular_dist_m(d, town_center_dir());
  const float springDist = angular_dist_m(d, spring_center_dir());
  const float moistureNoise = value_noise_3d(d.x * 8.0f, d.y * 8.0f, d.z * 8.0f, PLANET_SEED + 999);
  const float moisture = td_clamp(moistureNoise + (springDist < 65.0f ? 0.45f : 0.0f), 0.0f, 1.0f);

  int32_t biome;
  if (springDist < SPRING_RADIUS_M) {
    biome = 1; // spring
  } else if (townDist < TOWN_CHARTER_RADIUS_M) {
    biome = 0; // town
  } else if (elevationM > 36.0f || slope > 0.72f) {
    biome = 4; // peaks
  } else if (moisture > 0.42f || townDist < TOWN_CHARTER_RADIUS_M + 260.0f) {
    biome = 3; // forest
  } else {
    biome = 2; // meadow
  }

  return {elevationM, slope, moisture, biome};
}

// Convert hex sRGB 0xRRGGBB to linear RGB matching THREE.Color
inline float srgb_to_linear(float c) {
  return c <= 0.04045f ? c * (1.0f / 12.92f) : (c * (0.305306011f * c + 0.682171111f) + 0.012522878f) * c;
}

inline void color_for_terrain(const TerrainRes& t, float& outR, float& outG, float& outB) {
  // Base sRGB palette matching client/main.ts colorForTerrain()
  float br, bg, bb;
  if (t.biome == 0) { br = 0.659f; bg = 0.729f; bb = 0.561f; }       // #a8ba8f
  else if (t.biome == 1) { br = 0.353f; bg = 0.471f; bb = 0.376f; }  // #5a7860
  else if (t.biome == 3) { br = 0.545f; bg = 0.663f; bb = 0.478f; }  // #8ba97a
  else if (t.biome == 4) { br = 0.541f; bg = 0.529f; bb = 0.514f; }  // #8a8783
  else { br = 0.616f; bg = 0.722f; bb = 0.506f; }                    // #9db881

  float r = srgb_to_linear(br);
  float g = srgb_to_linear(bg);
  float b = srgb_to_linear(bb);

  const float cRockR = srgb_to_linear(0.478f), cRockG = srgb_to_linear(0.459f), cRockB = srgb_to_linear(0.431f);
  const float cSandR = srgb_to_linear(0.659f), cSandG = srgb_to_linear(0.588f), cSandB = srgb_to_linear(0.478f);
  const float cSnowR = srgb_to_linear(0.910f), cSnowG = srgb_to_linear(0.933f), cSnowB = srgb_to_linear(0.961f);

  if (t.elevationM < 0.0f && t.biome != 0) {
    const float w = td_clamp(-t.elevationM * 0.45f, 0.0f, 1.0f) * 0.7f;
    r = td_lerp(r, cSandR, w); g = td_lerp(g, cSandG, w); b = td_lerp(b, cSandB, w);
  }
  if (t.slope > 0.3f) {
    const float w = td_clamp((t.slope - 0.3f) / 0.45f, 0.0f, 1.0f) * 0.85f;
    r = td_lerp(r, cRockR, w); g = td_lerp(g, cRockG, w); b = td_lerp(b, cRockB, w);
  }
  if (t.elevationM > 46.0f) {
    const float w = td_clamp((t.elevationM - 46.0f) / 28.0f, 0.0f, 1.0f) * 0.9f;
    r = td_lerp(r, cSnowR, w); g = td_lerp(g, cSnowG, w); b = td_lerp(b, cSnowB, w);
  }
  const float ao = 0.86f + td_clamp(t.elevationM * 0.0045f, -0.18f, 0.2f);
  outR = td_min(1.0f, r * ao);
  outG = td_min(1.0f, g * ao);
  outB = td_min(1.0f, b * ao);
}

inline void tangent_frame(const Vec3& up, Vec3& right, Vec3& forward) {
  const float refX = td_abs(up.y) > 0.9f ? 1.0f : 0.0f;
  const float refY = td_abs(up.y) > 0.9f ? 0.0f : 1.0f;
  const float refZ = 0.0f;
  // right = normalize(cross(ref, up))
  const float rx = refY * up.z - refZ * up.y;
  const float ry = refZ * up.x - refX * up.z;
  const float rz = refX * up.y - refY * up.x;
  right = normalize3(rx, ry, rz);
  // forward = normalize(cross(up, right))
  const float fx = up.y * right.z - up.z * right.y;
  const float fy = up.z * right.x - up.x * right.z;
  const float fz = up.x * right.y - up.y * right.x;
  forward = normalize3(fx, fy, fz);
}

// Tileable 2D value noise for procedural textures
inline float tile_hash2(int32_t ix, int32_t iy, int32_t period, int32_t seed) {
  int32_t wx = ((ix % period) + period) % period;
  int32_t wy = ((iy % period) + period) % period;
  return hash3(wx, wy, period, seed);
}

inline float tile_noise_2d(float u, float v, int32_t period, int32_t seed) {
  const float x = u * static_cast<float>(period);
  const float y = v * static_cast<float>(period);
  const float fx0 = td_floor(x);
  const float fy0 = td_floor(y);
  const int32_t ix = static_cast<int32_t>(fx0);
  const int32_t iy = static_cast<int32_t>(fy0);
  const float fx = td_fade(x - fx0);
  const float fy = td_fade(y - fy0);
  const float a = tile_hash2(ix, iy, period, seed);
  const float b = tile_hash2(ix + 1, iy, period, seed);
  const float c = tile_hash2(ix, iy + 1, period, seed);
  const float d = tile_hash2(ix + 1, iy + 1, period, seed);
  return td_lerp(td_lerp(a, b, fx), td_lerp(c, d, fx), fy);
}

} // namespace

extern "C" {

uintptr_t get_arena_base() {
  return reinterpret_cast<uintptr_t>(g_arena);
}

int32_t get_arena_size() {
  return ARENA_BYTES;
}

float kernel_sample_elevation(float dx, float dy, float dz) {
  return sample_elevation_dir(normalize3(dx, dy, dz));
}

int32_t kernel_sample_terrain_out(float dx, float dy, float dz, float* out4) {
  const TerrainRes r = sample_terrain_dir(normalize3(dx, dy, dz));
  out4[0] = r.elevationM;
  out4[1] = r.slope;
  out4[2] = r.moisture;
  out4[3] = static_cast<float>(r.biome);
  return r.biome;
}

int32_t build_terrain_patch(
  float cx, float cy, float cz,
  float patchHalfM,
  int32_t segs,
  float* outPos,
  float* outNorm,
  float* outCol,
  float* outUv
) {
  const Vec3 center = normalize3(cx, cy, cz);
  Vec3 right, forward;
  tangent_frame(center, right, forward);

  const int32_t stride = segs + 1;
  const float invSegs = 1.0f / static_cast<float>(segs);
  const float invR = 1.0f / PLANET_RADIUS_M;

  int32_t vi = 0;
  for (int32_t iz = 0; iz <= segs; ++iz) {
    const float northM = (static_cast<float>(iz) * invSegs * 2.0f - 1.0f) * patchHalfM;
    for (int32_t ix = 0; ix <= segs; ++ix) {
      const float eastM = (static_cast<float>(ix) * invSegs * 2.0f - 1.0f) * patchHalfM;
      const Vec3 d = normalize3(
        center.x + (right.x * eastM + forward.x * northM) * invR,
        center.y + (right.y * eastM + forward.y * northM) * invR,
        center.z + (right.z * eastM + forward.z * northM) * invR
      );
      const TerrainRes t = sample_terrain_dir(d);
      const float r = PLANET_RADIUS_M + t.elevationM;
      const int32_t p3 = vi * 3;
      outPos[p3]     = d.x * r;
      outPos[p3 + 1] = d.y * r;
      outPos[p3 + 2] = d.z * r;

      color_for_terrain(t, outCol[p3], outCol[p3 + 1], outCol[p3 + 2]);

      const int32_t p2 = vi * 2;
      outUv[p2]     = eastM * (1.0f / 2.8f);
      outUv[p2 + 1] = northM * (1.0f / 2.8f);
      vi++;
    }
  }

  // Smooth vertex normals computed directly from grid neighbors (matches winding (a,b,c,b,d,c))
  for (int32_t iz = 0; iz <= segs; ++iz) {
    const int32_t z0 = iz > 0 ? iz - 1 : 0;
    const int32_t z1 = iz < segs ? iz + 1 : segs;
    for (int32_t ix = 0; ix <= segs; ++ix) {
      const int32_t x0 = ix > 0 ? ix - 1 : 0;
      const int32_t x1 = ix < segs ? ix + 1 : segs;

      const int32_t iL = (iz * stride + x0) * 3;
      const int32_t iR = (iz * stride + x1) * 3;
      const int32_t iD = (z0 * stride + ix) * 3;
      const int32_t iU = (z1 * stride + ix) * 3;

      const float tx = outPos[iR]     - outPos[iL];
      const float ty = outPos[iR + 1] - outPos[iL + 1];
      const float tz = outPos[iR + 2] - outPos[iL + 2];

      const float bx = outPos[iU]     - outPos[iD];
      const float by = outPos[iU + 1] - outPos[iD + 1];
      const float bz = outPos[iU + 2] - outPos[iD + 2];

      // cross(t, b) points outward along +radial normal (matches winding (a,b,c,b,d,c))
      const Vec3 n = normalize3(
        ty * bz - tz * by,
        tz * bx - tx * bz,
        tx * by - ty * bx
      );
      const int32_t o3 = (iz * stride + ix) * 3;
      outNorm[o3]     = n.x;
      outNorm[o3 + 1] = n.y;
      outNorm[o3 + 2] = n.z;
    }
  }

  return vi;
}

void step_entity_smoothing(
  float* displayPos,
  const float* targetPos,
  float* displayYaw,
  const float* targetYaw,
  int32_t count,
  float dtS,
  float lerpRate
) {
  const float alpha = 1.0f - td_exp(-lerpRate * dtS);
  for (int32_t i = 0; i < count; ++i) {
    const int32_t i3 = i * 3;
    displayPos[i3]     += (targetPos[i3]     - displayPos[i3])     * alpha;
    displayPos[i3 + 1] += (targetPos[i3 + 1] - displayPos[i3 + 1]) * alpha;
    displayPos[i3 + 2] += (targetPos[i3 + 2] - displayPos[i3 + 2]) * alpha;

    float diff = targetYaw[i] - displayYaw[i];
    while (diff > PI_F) diff -= TWO_PI_F;
    while (diff < -PI_F) diff += TWO_PI_F;
    displayYaw[i] += diff * alpha;
  }
}

void generate_noise_rgba(int32_t size, int32_t seed, int32_t octaves, uint8_t* outRgba) {
  if (size <= 0) return;
  const float invSize = 1.0f / static_cast<float>(size);
  const int32_t oct = octaves < 1 ? 1 : (octaves > 6 ? 6 : octaves);
  for (int32_t y = 0; y < size; ++y) {
    const float v = static_cast<float>(y) * invSize;
    for (int32_t x = 0; x < size; ++x) {
      const float u = static_cast<float>(x) * invSize;
      float sum = 0.0f;
      float amp = 0.5f;
      float norm = 0.0f;
      int32_t period = 4;
      for (int32_t o = 0; o < oct; ++o) {
        sum += amp * tile_noise_2d(u, v, period, seed + o * 131);
        norm += amp;
        amp *= 0.5f;
        period *= 2;
      }
      const float val = td_clamp(sum / norm, 0.0f, 1.0f);
      const uint8_t byteVal = static_cast<uint8_t>(val * 255.0f + 0.5f);
      const int32_t idx = (y * size + x) * 4;
      outRgba[idx]     = byteVal;
      outRgba[idx + 1] = byteVal;
      outRgba[idx + 2] = byteVal;
      outRgba[idx + 3] = 255;
    }
  }
}

} // extern "C"
