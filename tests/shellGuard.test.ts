import { describe, expect, it } from 'vitest'
import { mergesFromShell } from '../src/shared/shellGuard'

const refused = (command: string, branches: string[] = []) => mergesFromShell('Bash', { command }, branches)

describe('the publisher on its followed pull request: what its shell refuses', () => {
  it('refuses a merge, close or approval however it is spelled', () => {
    for (const cmd of [
      'gh pr merge 42 --squash',
      'gh -R o/r pr merge 42',
      'gh --repo o/r pr merge 42',
      'gh pr -R o/r merge 42',
      'cd x && gh pr close 42',
      'true; gh pr review 42 --approve',
      'echo ok | gh pr merge 42',
      '(gh pr merge 42)',
      'env GH_TOKEN=1 gh pr merge 42',
      'GH_TOKEN=1 gh pr merge 42',
      '/usr/local/bin/gh pr merge 42',
      '"C:/Program Files/GitHub CLI/gh.exe" pr merge 42',
      'sh -c "gh pr merge 42"',
      'echo "$(gh pr merge 42)"',
      'gh pr edit 42 --base release',
      'glab mr merge 7',
      'glab -R o/r mr approve 7',
      'gh api -X PUT repos/o/r/pulls/42/merge',
      'gh api repos/o/r/pulls/42/merge -X PUT',
      'gh api --method=PUT repos/o/r/pulls/42/merge',
      'gh api -XPUT repos/o/r/pulls/42/merge',
      'gh api -X PATCH repos/o/r/pulls/42 -f state=closed',
      'gh api repos/o/r/pulls/42 -f state=closed',
      'gh api repos/o/r/pulls/42/reviews -f event=APPROVE',
      'gh api graphql -f query="mutation { mergePullRequest(input: {}) { clientMutationId } }"',
      'gh api graphql -f query="mutation { closePullRequest(input: {}) { clientMutationId } }"',
      'gh api graphql -F query=@merge.graphql',
      'glab api -X PUT projects/1/merge_requests/7/merge',
      'glab api projects/1/merge_requests/7/approve -X POST',
      'glab api projects/1/merge_requests/7 -X PUT -f state_event=close',
      'curl -X PUT https://api.github.com/repos/o/r/pulls/42/merge',
      'curl -s https://api.github.com/repos/o/r/pulls/42',
      'wget --method=PUT https://api.github.com/repos/o/r/pulls/42/merge',
      'Invoke-WebRequest -Method Put -Uri https://api.github.com/repos/o/r/pulls/42/merge',
      'iwr https://api.github.com/graphql -Method Post',
      'curl -X PUT https://gitlab.example.com/api/v4/projects/1/merge_requests/7/merge',
      'git push origin HEAD:main',
      'git push origin HEAD:refs/heads/main',
      'git push origin main',
      'git push origin +feature:master',
      'git push origin HEAD:trunk',
      'git -C repo push origin HEAD:main',
      '/usr/bin/git push origin HEAD:main',
      'git push --mirror',
      'git push --all origin',
      'git push origin --delete feature',
      'git push origin :feature',
      'git push -d origin feature',
      "bash -c 'git push origin HEAD:main'"
    ])
      expect([cmd, refused(cmd, ['trunk'])]).toEqual([cmd, true])
  })

  it('lets it push its own branch, read, and reply', () => {
    for (const cmd of [
      'git push',
      'git push origin HEAD',
      'git push -u origin feature/dark-mode',
      'git push --force-with-lease origin feature',
      'git push origin HEAD:feature',
      'gh pr checks 42',
      'gh pr view 42 --json state',
      'gh pr comment 42 --body "I will not gh pr merge it"',
      'gh pr edit 42 --title x',
      'gh api repos/o/r/pulls/42',
      'gh api repos/o/r/pulls/42/comments',
      'gh api -X GET repos/o/r/pulls/42 -f per_page=5',
      'gh api repos/o/r/pulls/42/comments/9/replies -f body=done',
      'gh api -X POST repos/o/r/issues/42/comments -f body=done',
      'gh api graphql -f query="{ viewer { login } }"',
      'gh api graphql -f query="mutation { resolveReviewThread(input: {threadId: \\"x\\"}) { clientMutationId } }"',
      'glab mr note 7 -m done',
      'glab api projects/1/merge_requests/7',
      'glab api -X POST projects/1/merge_requests/7/notes -f body=done',
      'curl -s https://example.com/health',
      'git status',
      'echo gh pr merge'
    ])
      expect([cmd, refused(cmd, ['trunk'])]).toEqual([cmd, false])
    expect(mergesFromShell('Edit', { command: 'gh pr merge 1' })).toBe(false)
  })

  it('also refuses a push to the repository’s own default branch', () => {
    expect(refused('git push origin HEAD:develop', ['develop'])).toBe(true)
    expect(refused('git push origin HEAD:develop')).toBe(false)
  })
})
