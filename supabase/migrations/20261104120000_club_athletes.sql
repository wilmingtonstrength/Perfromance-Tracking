-- Club sport rosters (e.g. a softball club doing a training block). These athletes
-- are kept separate from youth/adult: type = 'club', tagged with a club name and an
-- age group, and kept off the record board / profiles for now (no ages on file).
alter table athletes add column if not exists club text;
alter table athletes add column if not exists club_group text;
