-- December 2026 adult program. Challenge: 5-10 Fly (first time as a challenge;
-- prior were broad jump, vertical, assault bike, 5-0-5, RSI). A Day = jump pair.
-- B Day = the timed 5-10 Fly, which doubles as the month's challenge attempts.
INSERT INTO adult_programs (month_key, label, program) VALUES (
  '2026-12', 'December 2026',
  '{
    "warmup": [
      {"name": "3-Minute Cardio", "detail": "Row, bike, jump rope, or run"},
      {"name": "Quadruped Rotation", "detail": "Hand behind head · 10 each"},
      {"name": "Half-Kneeling Hip Rocks", "detail": "Forward + lateral · 10 each"},
      {"name": "Ankle Rocks", "detail": "10 each"},
      {"name": "Heel-to-Toe Raises", "detail": "10"},
      {"name": "Cossack Squats", "detail": "5 each side"},
      {"name": "Iso Lunge", "detail": "30 sec each side"}
    ],
    "movement": {
      "days": [
        {"label": "A Day", "schedule": "Mon · Tue · Fri", "rounds": "3 rounds", "exercises": [
          {"name": "Single-Leg Box Jumps", "detail": "5 each side"},
          {"name": "Skater Bounds", "detail": "5 each side"}
        ]},
        {"label": "B Day", "schedule": "Wed · Thu · Sat", "rounds": "", "exercises": [
          {"name": "5-10 Fly", "detail": "4 timed reps · log your best"}
        ]}
      ],
      "note": "A Day = Mon / Tue / Fri.  B Day = Wed / Thu / Sat."
    },
    "challenge": {"note": "Fastest time of the month wins.", "testId": "5_10_fly"}
  }'::jsonb
) ON CONFLICT (month_key) DO UPDATE
  SET label = EXCLUDED.label, program = EXCLUDED.program, updated_at = NOW();
