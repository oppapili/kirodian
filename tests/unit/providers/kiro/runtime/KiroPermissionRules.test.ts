import { parseKiroPermissionRules } from '@/providers/kiro/runtime/KiroPermissionRules';

const USER_RULE = {
  capability: 'fs_write',
  effect: 'allow',
  match: ['/vault/a.md'],
  scope: 'user',
  source: '/home/u/.kiro/settings/permissions.yaml',
};

describe('parseKiroPermissionRules', () => {
  it('should read capability, targets, effect, scope and source of a rule', () => {
    const rules = parseKiroPermissionRules({ rules: [USER_RULE] });

    expect(rules).toEqual([{ ...USER_RULE, exclude: [] }]);
  });

  it('should keep exclude patterns and an unknown scope as written', () => {
    const rules = parseKiroPermissionRules({
      rules: [{ ...USER_RULE, exclude: ['/vault/b.md'], scope: 'something-new' }],
    });

    expect(rules?.[0]).toMatchObject({ exclude: ['/vault/b.md'], scope: 'something-new' });
  });

  it('should return an empty list when kiro-cli reports no rules', () => {
    expect(parseKiroPermissionRules({ rules: [] })).toEqual([]);
  });

  it('should return null when the answer has no rules array', () => {
    expect(parseKiroPermissionRules({ items: [] })).toBeNull();
  });

  it('should return null when the answer is not an object', () => {
    expect(parseKiroPermissionRules(null)).toBeNull();
  });

  it('should skip an entry that lacks a capability or an effect', () => {
    const rules = parseKiroPermissionRules({ rules: [{ scope: 'user' }, USER_RULE] });

    expect(rules).toHaveLength(1);
  });

  it('should return null when every entry is unreadable', () => {
    expect(parseKiroPermissionRules({ rules: [{ scope: 'user' }, 3] })).toBeNull();
  });

  it('should fill a missing scope and source with empty strings and drop non-string targets', () => {
    const rules = parseKiroPermissionRules({
      rules: [{ capability: 'execute_bash', effect: 'deny', match: ['rm', 7] }],
    });

    expect(rules).toEqual([{
      capability: 'execute_bash', effect: 'deny', exclude: [], match: ['rm'], scope: '', source: '',
    }]);
  });
});
