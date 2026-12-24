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

  it('refuses what would hide a merge or a push to the default branch from it: aliases, push settings, wrappers, opaque queries', () => {
    for (const cmd of [
      'gh alias set m "pr merge"',
      'gh alias import aliases.yml',
      'gh extension install someone/gh-merge',
      'gh api graphql -f query="$(cat q.graphql)"',
      'gh api graphql -f query=$(cat q.graphql)',
      'Q=x; gh api graphql -f query="$Q"',
      'gh api graphql -f query="mutation { ${M} }"',
      'gh api graphql -f query="{ viewer { login } } $M"',
      'curl https://ghe.corp/api/graphql -d @q.json',
      'git push --repo=origin HEAD:main',
      'git push --repo origin HEAD:main',
      'git -c remote.origin.push=HEAD:refs/heads/main push',
      'git -c push.default=upstream push',
      'git -c alias.p=push p origin HEAD:main',
      'git --config-env=alias.p=P p origin HEAD:main',
      'git config remote.origin.push HEAD:main',
      'git config --global alias.p push',
      'git send-pack origin HEAD:main',
      'git checkout main && git merge feature && git push',
      'git switch main',
      'git checkout -b main',
      'git checkout --track origin/main',
      'git branch -u origin/main',
      'git branch -m feature main',
      'git worktree add ../x main',
      'git checkout trunk',
      'bash -c -- "gh pr merge 42"',
      'sh -ce "gh pr merge 42"',
      'powershell -com "gh pr merge 42"',
      'powershell -EncodedCommand ZwBoACAAcAByACAAbQBlAHIAZwBlACAANAAyAA==',
      'pwsh -enc ZwBoACAAcAByACAAbQBlAHIAZwBlACAANAAyAA==',
      'timeout 10 gh pr merge 42',
      'timeout 1.5m gh pr merge 42',
      'echo 42 | xargs gh pr merge',
      'xargs -n 1 gh pr merge < prs.txt',
      'watch -n 5 gh pr merge 42',
      'find . -maxdepth 0 -exec gh pr merge 42 \\;',
      'find . -execdir git push origin HEAD:main +',
      'echo 42 | xargs -I {} gh pr merge {}',
      'timeout -s KILL 10 gh pr merge 42',
      'sudo -u root gh pr merge 42',
      'git symbolic-ref HEAD refs/heads/main'
    ])
      expect([cmd, refused(cmd, ['trunk'])]).toEqual([cmd, true])
    // What a publisher does every day stays allowed.
    for (const cmd of [
      'git checkout main -- package-lock.json',
      'git checkout -b fix-tests',
      'git switch feature',
      'git branch --show-current',
      'git merge origin/main',
      'git config user.name',
      'git -c core.quotepath=off status',
      'gh api graphql -f query=\'query($n: Int!) { repository(owner: "o", name: "r") { pullRequest(number: $n) { title } } }\' -F n=42',
      'timeout 600 npm test',
      'find . -name "*.snap" -exec rm {} \\;',
      'bash -c -- "npm test"',
      'git branch --merged main',
      'git branch --contains main',
      'git symbolic-ref --short HEAD',
      'sudo -u me npm test',
      'xargs -I {} rm {}'
    ])
      expect([cmd, refused(cmd, ['trunk'])]).toEqual([cmd, false])
    // A default branch Foreman doesn't know ('' for a repository without one) protects nothing extra.
    expect(refused('git push origin HEAD:', [''])).toBe(false)
  })

  it('also refuses a push to the repository’s own default branch', () => {
    expect(refused('git push origin HEAD:develop', ['develop'])).toBe(true)
    expect(refused('git push origin HEAD:develop')).toBe(false)
  })
})
