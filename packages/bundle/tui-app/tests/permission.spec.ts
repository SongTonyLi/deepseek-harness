/** Permission-preset rows, labels, and argument matching. */

import { describe, expect, it } from 'vitest'
import type { PresetOption } from '@deepseek-ai/dsh-permission-presets'
import { autoReviewModelLabel, autoReviewNotice, matchPermission, permissionHint, permissionItems, permissionName } from '../src/permission.ts'

const options: readonly PresetOption[] = [
  { value: 'workspace-write', name: 'workspace-write', description: 'Write inside the workspace.' },
  { value: 'danger-full-access', name: 'Full access', description: 'Full file access without approval prompts.' },
]

describe('permission preset rows', () => {
  it('lists catalog options in contribution order', () => {
    expect(permissionItems(options)).toEqual([
      { value: 'workspace-write', label: 'workspace-write', description: 'Write inside the workspace.' },
      { value: 'danger-full-access', label: 'Full access', description: 'Full file access without approval prompts.' },
    ])
    expect(permissionItems([{ value: 'auto', name: 'Auto review' }])).toEqual([
      { value: 'auto', label: 'Auto review' },
    ])
  })

  it('names the preset in force, falling back to its raw id', () => {
    expect(permissionName(options, 'danger-full-access')).toBe('Full access')
    expect(permissionName(options, 'custom')).toBe('custom')
    expect(permissionHint(options, 'workspace-write')).toBe('current: workspace-write · Esc keeps it')
    expect(permissionHint(options, 'custom')).toBe('current: custom · Esc keeps it')
  })

  it('matches an argument against catalog values without case', () => {
    expect(matchPermission(options, 'Danger-Full-Access')).toBe('danger-full-access')
    expect(matchPermission(options, 'workspace-write')).toBe('workspace-write')
    expect(matchPermission(options, 'yolo')).toBeNull()
  })
})

describe('Auto review disclosure', () => {
  const primary = { provider: 'test-provider', model: 'test-model' }

  it('resolves explicit, primary, auxiliary, and fallback reviewer labels', () => {
    expect(autoReviewModelLabel([], primary)).toBe('test-provider/test-model')
    expect(autoReviewModelLabel([{ ns: 'auxiliary-model-auto-review', value: null }], primary)).toBe('test-provider/test-model')
    expect(autoReviewModelLabel([{ ns: 'auxiliary-model-auto-review', value: [] }], primary)).toBe('test-provider/test-model')
    expect(autoReviewModelLabel([{ ns: 'auxiliary-model-auto-review', value: { model: 'primary' } }], primary)).toBe('test-provider/test-model')
    expect(autoReviewModelLabel([
      { ns: 'auxiliary-model-auto-review', value: { model: 'auxiliary' } },
      { ns: 'auxiliary-model', value: { model: { provider: 'shared', model: 'reviewer' } } },
    ], primary)).toBe('shared/reviewer')
    expect(autoReviewModelLabel([
      { ns: 'auxiliary-model-auto-review', value: { model: 'auxiliary' } },
      { ns: 'auxiliary-model', value: { model: 'automatic' } },
    ], primary)).toBe('shared auxiliary model')
    expect(autoReviewModelLabel([
      { ns: 'auxiliary-model-auto-review', value: { model: { provider: 'custom', model: 'judge' } } },
    ], primary)).toBe('custom/judge')
    expect(autoReviewModelLabel([
      { ns: 'auxiliary-model-auto-review', value: { model: { provider: 'custom', model: '' } } },
    ], primary)).toBe('test-provider/test-model')
    expect(autoReviewModelLabel([
      { ns: 'auxiliary-model-auto-review', value: { model: { provider: '', model: 'judge' } } },
    ], primary)).toBe('test-provider/test-model')
    expect(autoReviewModelLabel([
      { ns: 'auxiliary-model-auto-review', value: { model: { provider: 1, model: 'judge' } } },
    ], primary)).toBe('test-provider/test-model')
    expect(autoReviewModelLabel([
      { ns: 'auxiliary-model-auto-review', value: { model: { provider: 'custom', model: 1 } } },
    ], primary)).toBe('test-provider/test-model')
    expect(autoReviewModelLabel([
      { ns: 'auxiliary-model-auto-review', value: { model: null } },
    ], primary)).toBe('test-provider/test-model')
    expect(autoReviewModelLabel([
      { ns: 'auxiliary-model-auto-review', value: { model: [] } },
    ], primary)).toBe('test-provider/test-model')
  })

  it('formats the notice with resolved or unavailable sandbox mode', () => {
    expect(autoReviewNotice([], primary, 'workspace-write'))
      .toBe('Auto review model: test-provider/test-model · uses extra tokens · sandbox: workspace-write')
    expect(autoReviewNotice([], primary, undefined))
      .toBe('Auto review model: test-provider/test-model · uses extra tokens · sandbox: unavailable')
  })
})
