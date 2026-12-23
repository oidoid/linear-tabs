import {expect, test} from 'bun:test'
import {mkdtemp, rename, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {retestReason} from './release-tested.ts'

test('tested: the same commit needs no retest', async () => {
  await using repo = await TmpRepo.new()
  expect(await retestReason(repo.tested, repo.dir)).toBeUndefined()
})

test('tested: docs and release scripts need no retest', async () => {
  await using repo = await TmpRepo.new()
  await repo.write('readme.md')
  await repo.write('docs/spec.md')
  await repo.write('bin/release.ts')
  await repo.write('bin/release-git.test.ts')
  await repo.commit()
  expect(await retestReason(repo.tested, repo.dir)).toBeUndefined()
})

for (const path of [
  'src/a.ts',
  'public/a.md',
  'package.json',
  'bin/build.ts',
  'bin/release/a.ts',
  'src/bin/release.ts',
  'docs/a.md.ts'
])
  test(`tested: a changed ${path} needs a retest, and only it is named`, async () => {
    await using repo = await TmpRepo.new()
    await repo.write('readme.md')
    await repo.write(path)
    await repo.commit()
    expect(await retestReason(repo.tested, repo.dir)).toBe(
      `changed since ${repo.tested}: ${path}`
    )
  })

test('tested: a source file renamed to Markdown needs a retest', async () => {
  await using repo = await TmpRepo.new()
  await rename(`${repo.dir}src/index.ts`, `${repo.dir}index.md`)
  await repo.commit()
  expect(await retestReason(repo.tested, repo.dir)).toBe(
    `changed since ${repo.tested}: src/index.ts`
  )
})

for (const tested of ['0123abc', '', '--all'])
  test(`tested: an unknown commit, ${JSON.stringify(tested)}, needs a retest`, async () => {
    await using repo = await TmpRepo.new()
    expect(await retestReason(tested, repo.dir)).toBe(
      `no commit ${JSON.stringify(tested)}`
    )
  })

test('tested: a dirty tree needs a retest, even for an untracked file', async () => {
  await using repo = await TmpRepo.new()
  await repo.write('src/index.ts')
  await repo.write('src/new.ts')
  expect(await retestReason(repo.tested, repo.dir)).toBe(
    'uncommitted changes: src/index.ts, src/new.ts'
  )
})

test('tested: later shell commands stay in the current folder', async () => {
  await using repo = await TmpRepo.new()
  await retestReason(repo.tested, repo.dir)
  expect((await Bun.$`pwd`.text()).trim()).toBe(process.cwd())
})

/** a scratch Git repo whose first commit is the tested one. */
class TmpRepo {
  static async new(): Promise<TmpRepo> {
    const dir = `${await mkdtemp(join(tmpdir(), 'linear-tabs-tested-'))}/`
    await Bun.$`git init --quiet`.cwd(dir)
    const repo = new TmpRepo(dir)
    await repo.write('src/index.ts', 'source\n')
    await repo.commit()
    repo.tested = (await Bun.$`git rev-parse HEAD`.cwd(dir).text()).trim()
    return repo
  }

  readonly dir: string
  tested: string = ''

  private constructor(dir: string) {
    this.dir = dir
  }

  async commit(): Promise<void> {
    await Bun.$`git add --all`.cwd(this.dir)
    // CI has no Git identity, and a signing key would prompt.
    await Bun.$`git -c user.name=test -c user.email=test@example.com -c commit.gpgsign=false commit --quiet --message=test`.cwd(
      this.dir
    )
  }

  async write(path: string, text: string = 'changed\n'): Promise<void> {
    await Bun.write(`${this.dir}${path}`, text)
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await rm(this.dir, {recursive: true, force: true})
  }
}
