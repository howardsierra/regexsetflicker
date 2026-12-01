# Regex Set Flicker

A SillyTavern extension that groups your **global regex scripts into sets** so you can switch a whole set on or off at once. You can also link each set to a **UI theme**, so the right regexes come on by themselves when you change themes.

## Install

In SillyTavern, open **Extensions → Install extension** and paste:

```
https://github.com/howardsierra/regexsetflicker
```

The panel shows up under **Extensions** as **Regex Set Flicker**.

## Setting up a set for a theme

1. Switch to the theme, and turn on the regexes it needs (the way you do now).
2. In **Regex Set Flicker**, press **+** to make a set. Its name defaults to the current theme's name.
3. Press **Use what's on now** to add every regex that's currently on. Untick any that aren't really part of this theme (for example general cleanup regexes you always keep on).
4. Choose the theme under **Linked theme**.

Do this once per theme.

## Switching

- **Change theme.** If a set is linked to the new theme, it switches on automatically.
- **Quick switch buttons.** One click per set, at the top of the panel and under the wand menu (**Regex Sets**). The dot shows the set's state: green means all on, half means partly on, empty means off.
- **Slash command.** `/regexset Dark` switches the set named "Dark" on. `/regexset off` turns every set off. `/regexset` on its own lists your sets. This works in Quick Replies too.

## Options

| Option | What it does |
| --- | --- |
| **Exclusive** (on by default) | Switching a set on turns off the regexes that belong to *other* sets. Regexes that aren't in any set are never touched, so shared or always-on regexes are safe. A regex in several sets stays on if the set you switch to includes it. |
| **Switch sets automatically when the theme changes** | Turns theme linking on or off. |
| **Theme with no linked set** | When you switch to a theme with no set: leave your regexes as they are, or turn every set off. |
| **Re-render the chat after switching** | Reloads the open chat so display-only regexes update straight away. |
| **Notify** | Shows a short toast when a set switches automatically. |

## Notes

- Sets keep track of regexes by their ID. If you delete and re-import a regex, the set finds it again by name. If a regex is gone completely, the set shows a warning with a link to remove it.
- Only **global** regex scripts are handled. Character-scoped and preset-scoped regexes are left alone.
- The toggles in SillyTavern's own Regex panel stay in step with this extension.
