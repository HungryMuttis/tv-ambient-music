# Project instructions

## Git identity and publishing

- User commits must use the repository's configured Git identity: `HungryMuttis` (`88585435+HungryMuttis@users.noreply.github.com`). Do not change that identity when making AI-authored commits.
- Before making any commit on behalf of the AI, explicitly override the commit name to `AI`, for example:

  ```powershell
  git -c user.name="AI" commit -m "Describe the change"
  ```

  Keep the configured email unchanged unless the user provides a separate AI-associated email. GitHub may attribute commits using the account's noreply email to HungryMuttis even when the displayed commit name is `AI`.
- Never commit or push unless the user explicitly asks for that action. Before pushing, confirm the active GitHub account is HungryMuttis; if it cannot be verified, ask the user to sign in/select the correct account first.
