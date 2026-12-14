BEGIN;
-- Fingerprints of the original 007 UTF-8 literals. Check the two fields
-- independently, so editing one prompt does not block upgrading the other.
DO $miralan$
DECLARE
    old_background CONSTANT text := '3807798c11cc55c1d9b8a7ef69cabfece43ecc0e9926dafbeaed5a4ad556d518';
    old_gameplay CONSTANT text := 'e4a45079afbb973cd246979d5b70b85a649ecc613fa9e9991e0b45271f46beb9';
    new_background CONSTANT text := '你正在玩《弥澜》。弥澜是一颗有生命的星球。明澜的人类在村落中独立生活，玄墨的墨怪是弥澜身体的一部分。野外有河流、渡船和遗迹，两个阵营在村庄周围相遇时会发生冲突。';
    new_gameplay CONSTANT text := '旅人可以先观察，选择阵营后再参与互动。明澜可与村民交谈、保护村庄，清除守卫后按现场提示修复祭坛。玄墨可用自身形态的技能争夺村庄。更换阵营需要前往相应的洗礼地点。根据当前身份、可用动作和互动提示行事，每次行动后检查位置、生命和周围的变化。';
BEGIN
    UPDATE ai_game_prompt SET background = new_background
    WHERE singleton AND encode(sha256(convert_to(background, 'UTF8')), 'hex') = old_background;
    UPDATE ai_game_prompt SET gameplay = new_gameplay
    WHERE singleton AND encode(sha256(convert_to(gameplay, 'UTF8')), 'hex') = old_gameplay;

    -- 008 copied the defaults to these IDs. Leave renamed, edited or deleted rows alone.
    UPDATE ai_shared_prompts SET content = new_background
    WHERE id = 1 AND title = '游戏背景'
      AND encode(sha256(convert_to(content, 'UTF8')), 'hex') = old_background;
    UPDATE ai_shared_prompts SET content = new_gameplay
    WHERE id = 2 AND title = '基础玩法'
      AND encode(sha256(convert_to(content, 'UTF8')), 'hex') = old_gameplay;
END;
$miralan$;
COMMIT;
