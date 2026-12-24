export type TieBreakerKey =
  | 'TOTAL_POINTS'
  | 'WWCD'
  | 'PLACEMENT_POINTS'
  | 'FINISH_POINTS'
  | 'BEST_MATCH_POINTS'
  | 'LATEST_MATCH_PLACEMENT';

export interface ScoringRulesConfig {
  name: string;
  finishPointValue: number;
  placementPoints: Record<number, number>;
  tieBreakers: TieBreakerKey[];
}

export const DEFAULT_TIE_BREAKERS: TieBreakerKey[] = [
  'TOTAL_POINTS',
  'WWCD',
  'PLACEMENT_POINTS',
  'FINISH_POINTS',
  'BEST_MATCH_POINTS',
  'LATEST_MATCH_PLACEMENT',
];

/** Official BGMI 10-point placement format (1st=10, 2nd=6, 3rd=5, 4th=4, 5th=3, 6th=2, 7th-8th=1, 1 pt/finish). */
export const BGMI_OFFICIAL_10PT_PRESET: ScoringRulesConfig = {
  name: 'BGMI Official 10-Point',
  finishPointValue: 1,
  placementPoints: {
    1: 10,
    2: 6,
    3: 5,
    4: 4,
    5: 3,
    6: 2,
    7: 1,
    8: 1,
  },
  tieBreakers: DEFAULT_TIE_BREAKERS,
};

/** Classic 15-point BGMI tournament format (1st=15, 2nd=12, 3rd=10, ..., 1 pt/finish). */
export const BGMI_CLASSIC_15PT_PRESET: ScoringRulesConfig = {
  name: 'BGMI Classic 15-Point',
  finishPointValue: 1,
  placementPoints: {
    1: 15,
    2: 12,
    3: 10,
    4: 8,
    5: 6,
    6: 4,
    7: 2,
    8: 1,
    9: 1,
    10: 1,
  },
  tieBreakers: DEFAULT_TIE_BREAKERS,
};

export const BUILTIN_SCORING_PRESETS: Record<string, ScoringRulesConfig> = {
  bgmi_10pt: BGMI_OFFICIAL_10PT_PRESET,
  bgmi_15pt: BGMI_CLASSIC_15PT_PRESET,
};
