/**
 * a Chromium manifest version's parts: one to four dot-separated integers,
 * each 0 to 65535, with no leading zeros; undefined when it isn't one.
 */
export function parseVersion(str: string): number[] | undefined {
  const parts = str.split('.')
  if (parts.length > 4) return
  const nums: number[] = []
  for (const part of parts) {
    if (!/^(0|[1-9]\d{0,4})$/.test(part)) return
    const num = Number(part)
    if (num > 65_535) return
    nums.push(num)
  }
  return nums
}

/**
 * negative, zero, or positive as l is older than, the same as, or newer than r;
 * missing parts are 0.
 */
export function compareVersions(
  l: readonly number[],
  r: readonly number[]
): number {
  for (let i = 0; i < Math.max(l.length, r.length); i++) {
    const diff = (l[i] ?? 0) - (r[i] ?? 0)
    if (diff) return diff
  }
  return 0
}

/** the newest version among release zip names, eg linear-tabs-0.1.0.zip. */
export function newestReleased(names: readonly string[]): string | undefined {
  let newest: {str: string; nums: number[]} | undefined
  for (const name of names) {
    const str = /^linear-tabs-(.+)\.zip$/.exec(name)?.[1]
    const nums = str == null ? undefined : parseVersion(str)
    if (!str || !nums) continue
    if (!newest || compareVersions(nums, newest.nums) > 0) newest = {str, nums}
  }
  return newest?.str
}

/**
 * why a version can't be uploaded, since the store rejects a repeated or
 * older one; undefined when it's newer than every earlier release zip.
 */
export function checkReleaseVersion(
  version: string,
  zipNames: readonly string[]
): string | undefined {
  const nums = parseVersion(version)
  if (!nums)
    return (
      `${version} isn't a Chromium version: one to four dot-separated ` +
      `integers from 0 to 65535, eg 0.1.0.`
    )
  const newest = newestReleased(zipNames)
  if (newest != null && compareVersions(nums, parseVersion(newest)!) <= 0)
    return (
      `${version} isn't newer than the last release, ${newest}. Bump it, ` +
      `eg bun run release ${bump(newest)}.`
    )
  return
}

/** the version with its last part one higher. */
function bump(version: string): string {
  const nums = parseVersion(version)!
  nums[nums.length - 1]!++
  return nums.join('.')
}
