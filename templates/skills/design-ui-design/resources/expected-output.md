```html
<!DOCTYPE html>
<html lang="<language code>">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title><Ticket title> — UI design</title>
<style>
  :root {
    /* <the product's tokens: colours, type scale, spacing, radius> */
  }
  /* <layout and components, mobile first, one media query for wide screens> */
</style>
</head>
<body>
  <nav class="screens" aria-label="Screens">
    <button data-screen="<screen-id>" aria-current="true"><Screen name></button>
    <button data-screen="<screen-id>"><Screen name — state></button>
  </nav>

  <main>
    <section id="<screen-id>" class="screen">
      <!-- <one screen, in one state, with realistic content> -->
    </section>
    <section id="<screen-id>" class="screen" hidden>
      <!-- <the same screen in its next state: empty, loading, error, success> -->
    </section>
  </main>

  <script>
    // <a few lines: switch screens, open a dialog, show a validation message>
  </script>
</body>
</html>
```
