# Shopping List

A clean, self-contained, mobile-friendly **Shopping List** web app built with plain HTML, CSS, and JavaScript.

## Features

- **Ready on first launch:** Starts with `Detersivo piatti` and `Sale lavastoviglie` unchecked when no saved list exists yet.
- **Preserves item names:** Keeps the exact language, casing, accents, and spelling you enter, while trimming leading/trailing whitespace and ignoring blank input.
- **Easy status updates:** Check items off to mark them as purchased (kept readable and visually distinct), or uncheck them to move them back to the **To buy** list.
- **Delete any item:** Remove individual items at any time. If you delete every item, the list stays empty across reloads.
- **Mobile-friendly controls:** Responsive layout with comfortable touch targets and readable text on narrow phone screens.

## Browser Storage Note

Your shopping list is stored locally in `localStorage` **in the specific browser (and device/profile) used to open the app**. There is no backend server or user account, so:

- Items persist automatically across page reloads and browser restarts in that same browser.
- Opening the app in a different browser, device, or private/incognito window starts with its own separate local storage.
- Clearing site data for the page resets the stored list.

## Run Locally

Because the app uses relative asset paths and zero build tools, you can run it directly or with any static file server:

### Option 1: Local HTTP server (recommended)

From the project directory, run:

```bash
python3 -m http.server 8080
```

Then open <http://localhost:8080> in your browser.

### Option 2: Open the HTML file directly

Open `index.html` directly in any modern web browser.
