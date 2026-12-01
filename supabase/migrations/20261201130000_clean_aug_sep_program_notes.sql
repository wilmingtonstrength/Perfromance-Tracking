-- August + September adult programs: client-facing schedule note only (drop the
-- space/logistics rationale), since these months now repeat every 6 months.
UPDATE adult_programs
SET program = jsonb_set(program, '{movement,note}', '"A Day = Mon / Tue / Fri.  B Day = Wed / Thu / Sat."'::jsonb),
    updated_at = NOW()
WHERE month_key IN ('2026-08', '2026-09');
