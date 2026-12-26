export const WORLD_TITLE = "TrueDay";
export const WORLD_PHASE = "Phase 0";

/** Spherical planet radius in millimeters (2 km radius = ~12.57 km circumference). */
export const PLANET_RADIUS_MM = 2_000_000n;
export const PLANET_RADIUS_M = Number(PLANET_RADIUS_MM) / 1000;

/** Physical & simulation constants */
export const GRAVITY_SURFACE_MS2 = 9.81;
export const DAY_LENGTH_SECONDS = 1200; // 20-minute full solar day in Phase 0 for observable day/night
export const ATMOSPHERE_SCALE_HEIGHT_M = 1800;
export const ORBIT_ALTITUDE_M = 1400; // Debug orbit ascent altitude [F]
export const SPACE_ALTITUDE_M = 3500;

/** Tick rates (Hz) */
export const TICK_RATE_S0_HZ = 1;
export const TICK_RATE_S1_HZ = 0.2;
export const TICK_RATE_S2_HZ = 20;
export const TICK_RATE_S3_HZ = 20;
export const TICK_DT_S = 1 / TICK_RATE_S2_HZ;

/** Interaction & world distances (meters) */
export const S3_INTERACT_RADIUS_M = 1.5;
export const S3_BREAK_RADIUS_M = 3.0;
export const PROXIMITY_CHAT_RANGE_M = 35;
export const WITNESS_RANGE_M = 28;
export const TOWN_CHARTER_RADIUS_M = 85;
export const SPRING_RADIUS_M = 16;

/** QuadCube grid resolution per face */
export const QUADCUBE_CELLS_PER_FACE = 16; // 6 * 16 * 16 = 1,536 cells planet-wide

/** Biology & thermals */
export const NOMINAL_CORE_TEMP_K = 310.15; // 37.0 °C
export const HYPOTHERMIA_WARNING_K = 308.5;
export const HYPOTHERMIA_FATAL_K = 301.15; // 28.0 °C
export const HYPERTHERMIA_FATAL_K = 316.15; // 43.0 °C
export const FALL_DAMAGE_THRESHOLD_MS = 7.0;

/** S3 Micro Hearth chemistry */
export const WOOD_IGNITION_TEMP_K = 573.0; // 300 °C
export const WATER_BOIL_TEMP_K = 373.15; // 100 °C
export const WOOD_ENERGY_MJ_PER_KG = 15.0;
export const COOKED_PROGRESS_MIN = 0.45;
export const CHARRED_PROGRESS_MIN = 1.15;

/** Governance & Lineage */
export const DETENTION_DURATION_S = 45;
export const BANISHMENT_DURATION_S = 90;
export const CHILD_MATURATION_SECONDS = 120;
export const INITIAL_BOTMEN_COUNT = 12;
export const MIN_BOTMEN_COUNT = 4;
export const PERSIST_INTERVAL_MS = 15_000;

/** Planet seed */
export const PLANET_SEED = 20261226;

/** Avatar physics */
export const PLAYER_EYE_HEIGHT_M = 1.65;
export const WALK_SPEED_MS = 4.6;
export const SPRINT_SPEED_MS = 7.8;
export const JUMP_VELOCITY_MS = 5.4;
