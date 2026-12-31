export const connectionTemplate = `<!DOCTYPE html>
<html lang="en"{{htmlAttrs}}>
<head>
  <meta charset="utf-8">
  <meta name="robots" content="nofollow,noarchive,noindex">
  <title>{{code}}: {{message}}</title>
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="color-scheme" content="light dark">
  <meta name="title" content="{{code}}: {{message}}">
  <meta name="description" content="{{description}}">
  <meta property="og:title" content="{{code}}: {{message}}">
  <meta property="og:description" content="{{description}}">
  <meta property="twitter:title" content="{{code}}: {{message}}">
  <meta property="twitter:description" content="{{description}}">
  <script>
    // resolve the theme before first paint: saved choice, otherwise the system setting
    (() => {
      let saved = null;
      try { saved = localStorage.getItem('theme'); } catch (e) {}
      const system = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
      document.documentElement.dataset.theme = saved === 'light' || saved === 'dark' ? saved : system;

      // lead the tab title with the site's domain, like "app.example.com | 502: Bad Gateway"
      if (window.location.hostname) {
        document.title = window.location.hostname + ' | ' + document.title;
      }
    })();
  </script>
  <style>
    /* colors follow the Pangolin dashboard theme */
    :root {
      color-scheme: light;
      --bg: #ffffff;
      --fg: #09090b;
      --muted-fg: #71717a;
      --border: #e4e4e7;
      --primary: #f36118;
      --primary-hover: #e0540f;
      --primary-fg: #ffffff;
      --ok: #16a34a;
      --warning: #d97706;
      --error: #dc2626;
      --hover: #f4f4f5;
    }

    :root[data-theme="dark"] {
      color-scheme: dark;
      --bg: #141415;
      --fg: #fafafa;
      --muted-fg: #a1a1aa;
      --border: rgba(255, 255, 255, 0.1);
      --ok: #22c55e;
      --warning: #f59e0b;
      --error: #ef4444;
      --hover: #27272a;
    }

    * { box-sizing: border-box; }

    body {
      margin: 0;
      background: var(--bg);
      color: var(--fg);
      font: 15px/1.6 "Mona Sans", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      -webkit-font-smoothing: antialiased;
    }

    main {
      max-width: 460px;
      margin: 0 auto;
      padding: 14vh 20px 48px;
    }

    @media (max-width: 640px) {
      main { padding-top: 20px; } /* same as the side padding */
    }

    .header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      margin-bottom: 32px;
    }

    .logo { min-width: 0; color: var(--fg); }
    .logo svg, .logo img { display: block; width: auto; height: 28px; max-width: min(220px, 100%); object-fit: contain; }
    .logo-text { font-size: 18px; font-weight: 600; text-decoration: none; }
    .logo .logo-dark, :root[data-theme="dark"] .logo .logo-light { display: none; }
    :root[data-theme="dark"] .logo .logo-dark { display: block; }
    .support { margin: 8px 0 0; }
    .support a { color: var(--fg); }

    .theme-toggle {
      display: inline-flex;
      flex: none;
      align-items: center;
      gap: 8px;
      height: 32px;
      margin-right: -8px; /* keep the label flush with the content edge */
      padding: 0 8px;
      border: 0;
      border-radius: 8px;
      background: transparent;
      color: var(--fg);
      font: inherit;
      font-size: 14px;
      font-weight: 500;
      cursor: pointer;
    }

    .theme-toggle:hover { background: var(--hover); }
    .theme-toggle svg { width: 16px; height: 16px; display: none; }
    .theme-toggle[data-icon="light"] .i-sun,
    .theme-toggle[data-icon="dark"] .i-moon { display: block; }

    .code {
      margin: 0 0 4px;
      font-size: 13px;
      color: var(--muted-fg);
    }

    h1 {
      margin: 0 0 8px;
      font-size: 24px;
      font-weight: 600;
      line-height: 1.3;
      letter-spacing: -0.015em;
    }

    p { margin: 0; }

    .muted { color: var(--muted-fg); }

    .table {
      margin: 28px 0;
      padding: 0;
      list-style: none;
      border: 1px solid var(--border);
      border-radius: 8px;
    }

    .table li {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 16px;
      padding: 10px 14px;
      font-size: 14px;
    }

    .table li + li { border-top: 1px solid var(--border); }
    .table li > span:first-child { flex-shrink: 0; }

    /* the status table reads top to bottom as the request path: browser -> tunnel -> application */
    .status li { position: relative; }

    .status .node {
      display: inline-flex;
      align-items: center;
      gap: 12px;
    }

    .status .value {
      color: var(--muted-fg);
      font-size: 13px;
    }

    .status .dot {
      position: relative;
      z-index: 1;
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--muted-fg);
    }

    .status [data-state="ok"] .dot { background: var(--ok); }
    .status [data-state="warning"] .dot { background: var(--warning); }
    .status [data-state="error"] .dot { background: var(--error); }

    /* the hop from this row's dot to the next row's dot, drawn above the row borders */
    .status li:not(:last-child)::after {
      content: "";
      position: absolute;
      z-index: 1;
      left: 17px;
      width: 2px;
      top: calc(50% + 7px);
      bottom: calc(-50% + 7px);
      border-radius: 1px;
      background: var(--muted-fg);
      opacity: .45;
    }

    .status li[data-link="ok"]::after {
      background: var(--ok);
      opacity: 1;
    }

    .status li[data-link="warning"]::after,
    .status li[data-link="error"]::after {
      background: linear-gradient(to bottom, var(--hop) 50%, transparent 0) 0 0 / 2px 4px;
      opacity: 1;
    }

    .status [data-link="warning"] { --hop: var(--warning); }
    .status [data-link="error"] { --hop: var(--error); }

    h2 {
      margin: 0 0 4px;
      font-size: 14px;
      font-weight: 600;
    }

    .btn {
      margin-top: 24px;
      height: 36px;
      padding: 0 16px;
      border: 0;
      border-radius: 8px;
      background: var(--primary);
      color: var(--primary-fg);
      font: inherit;
      font-size: 14px;
      font-weight: 500;
      cursor: pointer;
    }

    .btn:hover { background: var(--primary-hover); }

    footer {
      margin-top: 40px;
      font-size: 12px;
      color: var(--muted-fg);
    }

    .meta {
      margin: 0 0 16px;
      display: grid;
      grid-template-columns: max-content 1fr;
      gap: 2px 16px;
    }

    .meta > div { display: contents; }
    .meta dd { margin: 0; min-width: 0; display: flex; align-items: center; gap: 6px; }

    .copy {
      flex-shrink: 0;
      width: 14px;
      height: 14px;
      padding: 0;
      border: 0;
      background: none;
      color: inherit;
      cursor: pointer;
      display: grid;
      place-items: center;
    }

    .copy:hover { color: var(--fg); }
    .copy svg { width: 13px; height: 13px; }
    .copy .i-check { display: none; color: var(--ok); }
    .copy.copied .i-copy { display: none; }
    .copy.copied .i-check { display: block; }

    .meta code {
      font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
      font-size: 11.5px;
      word-break: break-all;
      user-select: all;
    }

    footer a { color: inherit; }
    footer a:hover { color: var(--fg); }
  </style>
  {{brandStyle}}
</head>
<body>

<main>
  <div class="header">
    {{logo}}
    <button type="button" class="theme-toggle" id="theme-toggle">
      <svg class="i-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2m-7.07-17.07 1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>
      <svg class="i-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>
      <span id="theme-label"></span>
    </button>
  </div>

  <p class="code">HTTP {{code}}</p>
  <h1 class="error-message">{{message}}</h1>
  <div class="what-happened">
    <p class="description muted">{{description}}</p>
  </div>

  <ul class="table status">
    <li id="client-status-card" data-state="warning">
      <span class="node"><span class="dot"></span><span>Your Browser</span></span>
      <span class="value status-text">Unknown</span>
    </li>
    <li id="network-status-card" data-state="ok">
      <span class="node"><span class="dot"></span><span>Tunnel</span></span>
      <span class="value status-text">Connected</span>
    </li>
    <li id="server-status-card" data-state="warning">
      <span class="node"><span class="dot"></span><span>Application</span></span>
      <span class="value status-text">Unknown</span>
    </li>
  </ul>

  <div class="what-can-i-do">
    <h2>What can I do?</h2>
    <p class="description muted">Please try again in a few minutes</p>
    {{support}}
  </div>

  <button type="button" class="btn" onclick="window.location.reload()">Try again</button>

  <footer>
    <dl class="meta">
      <div><dt>Time</dt><dd><code id="error-time">—</code></dd></div>
      {{requestRows}}
    </dl>
    {{attribution}}
  </footer>
</main>

<script>
  (() => {
    const $toggle = document.getElementById('theme-toggle');
    const $label = document.getElementById('theme-label');
    const media = window.matchMedia('(prefers-color-scheme: dark)');

    const getChoice = () => {
      try {
        const v = localStorage.getItem('theme');
        return v === 'light' || v === 'dark' ? v : 'system';
      } catch (e) {
        return 'system';
      }
    };

    const apply = (choice) => {
      const resolved = choice === 'system' ? (media.matches ? 'dark' : 'light') : choice;
      document.documentElement.dataset.theme = resolved;
      $toggle.dataset.icon = resolved;
      $label.textContent = { light: 'Light', dark: 'Dark', system: 'System' }[choice];
      $toggle.title = 'Current theme: ' + choice + '. Click to cycle themes.';
      $toggle.setAttribute('aria-label', $toggle.title);
    };

    $toggle.addEventListener('click', () => {
      const next = { light: 'dark', dark: 'system', system: 'light' }[getChoice()];
      try {
        if (next === 'system') localStorage.removeItem('theme'); else localStorage.setItem('theme', next);
      } catch (e) {}
      apply(next);
    });

    media.addEventListener('change', () => getChoice() === 'system' && apply('system'));
    apply(getChoice());
  })();

  (() => {
    document.getElementById('error-time').innerText = new Date().toLocaleString(undefined, {
      year: 'numeric', month: 'short', day: 'numeric',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
      timeZoneName: 'short',
    });

    const errorCode = parseInt('{{code}}', 10);

    if (!errorCode || isNaN(errorCode)) {
      console.warn('Cannot parse the error code:', errorCode);
      return;
    }

    // for temporary errors, check every 30s whether the page works again, and reload only once it does. a HEAD
    // request has no body, so a tab left open on this page costs almost nothing (the page is not re-downloaded)
    if ([408, 425, 429, 500, 502, 503, 504].includes(errorCode)) {
      const check = async () => {
        if (document.hidden) {
          return; // nobody is looking - check again when the tab becomes visible
        }

        try {
          const res = await fetch(window.location.href, { method: 'HEAD', cache: 'no-store', redirect: 'manual' });

          if (res.type === 'opaqueredirect' || res.status !== errorCode) {
            window.location.replace(window.location.href);
          }
        } catch (e) {
          // still unreachable - try again on the next tick
        }
      };

      setInterval(check, 30 * 1000);
      document.addEventListener('visibilitychange', check);
    }

    // the request path: browser -> Pangolin -> site (the connector holding the tunnel) -> the resource's target.
    // "visitor" text comes first, then what the person managing the resource in Pangolin should check
    const appName = document.documentElement.dataset.appName || 'Pangolin';
    const builtIn = (document.querySelector('.what-happened .description') || { textContent: '' }).textContent.trim(); // the generic text the server rendered
    let whatHappened = builtIn;
    let whatToDo = 'Please try again in a few minutes.';
    let states; // [state, text] for browser, tunnel, application

    const retrying = 'Try again in a few minutes. This page retries automatically and reloads once the application is back.';

    switch (errorCode) {
      // ---- Pangolin could not route the request ----
      case 404:
        states = [['ok', 'Working'], ['warning', 'Not Found'], ['warning', 'Not Found']];
        whatHappened = appName + ' has no resource for this address, or the application has no page at this path. If the site was just started, its tunnel may still be connecting.';
        whatToDo = 'Check the address for typos. If you manage this resource, make sure it exists in ' + appName + ' for this domain and that its site is online.';
        break;

      // ---- the tunnel is up: the application behind the site is the problem ----
      case 502:
        states = [['ok', 'Working'], ['ok', 'Connected'], ['error', 'Not Responding']];
        whatHappened = appName + ' reached the site, but the site could not get a valid response from the application. The application may be stopped, crashed or still starting, or the resource may point at the wrong address or port.';
        whatToDo = retrying + " If you manage this resource, check that the application is running and that the target's address and port are reachable from the site.";
        break;

      case 503:
        states = [['ok', 'Working'], ['ok', 'Connected'], ['error', 'Unavailable']];
        whatHappened = appName + ' reached the site, but this resource has no healthy target to send the request to. The application may be stopped or failing its health check.';
        whatToDo = retrying + ' If you manage this resource, check that the application is running and that its targets show as healthy in ' + appName + '.';
        break;

      case 504:
        states = [['ok', 'Working'], ['ok', 'Connected'], ['error', 'Not Responding']];
        whatHappened = appName + ' reached the site, but the application took too long to respond. It may be overloaded, stuck, or slow to handle this request.';
        whatToDo = retrying + " If you manage this resource, check the application's load and logs.";
        break;

      case 500:
        states = [['ok', 'Working'], ['ok', 'Connected'], ['error', 'Error']];
        whatHappened = 'The application ran into an error while handling the request. ' + appName + ' and the site are working.';
        whatToDo = retrying + " If you manage this resource, check the application's logs.";
        break;

      // ---- the request itself was the problem ----
      case 408:
        states = [['warning', 'Timed Out'], ['ok', 'Connected'], ['ok', 'Working']];
        whatHappened = 'The request was not completed in time, usually because of a slow or interrupted connection between your browser and ' + appName + '.';
        whatToDo = 'Check your internet connection. This page retries automatically.';
        break;

      case 429:
        states = [['warning', 'Rate Limited'], ['ok', 'Connected'], ['ok', 'Working']];
        whatHappened = 'Too many requests were sent to this application in a short time, so new ones are being refused for now.';
        whatToDo = 'Wait a minute. This page retries automatically and reloads once requests are allowed again.';
        break;

      case 400:
        whatHappened = 'The application could not understand the request your browser sent.';
        whatToDo = "Reload the page. If it keeps happening, clear this site's cookies and try again.";
        break;

      case 401:
        whatHappened = 'This application needs you to sign in before it can show this page.';
        whatToDo = 'Sign in and try again. If you were already signed in, your session may have expired.';
        break;

      case 403:
        whatHappened = "You do not have permission to open this page. Access is blocked by the resource's rules in " + appName + " or by the application itself.";
        whatToDo = 'If you think you should have access, contact the person who manages this application.';
        break;

      case 405:
        whatHappened = 'The application does not accept this kind of request at this address.';
        whatToDo = "Go back and try again from the application's own pages.";
        break;

      case 409:
        whatHappened = 'The request conflicts with the current state of the application, for example a change made somewhere else at the same time.';
        whatToDo = 'Reload the page and try again.';
        break;

      case 425:
        whatHappened = 'The application asked for this request to be sent again a little later.';
        whatToDo = 'Wait a moment. This page retries automatically.';
        break;

      case 410:
        whatHappened = 'This page has been removed from the application and is not coming back.';
        whatToDo = "Check the link, or open the application's home page.";
        break;

      case 413:
        whatHappened = 'The request is larger than this application accepts, for example a file upload that is too big.';
        whatToDo = 'Try a smaller file or less data.';
        break;
    }

    // codes without their own case above: decide the path from the range
    if (!states) {
      if (errorCode >= 400 && errorCode <= 499) {
        states = [['error', 'Request Error'], ['ok', 'Connected'], ['ok', 'Working']];
        if (whatHappened === builtIn) {
          whatHappened = 'The application could not complete this request.';
          whatToDo = 'Go back and try again. If it keeps happening, contact the person who manages this application.';
        }
      } else if (errorCode >= 500 && errorCode <= 599) {
        states = [['ok', 'Working'], ['ok', 'Connected'], ['error', 'Error']];
        whatHappened = 'The application returned an error. ' + appName + ' and the site are working.';
        whatToDo = "Try again in a few minutes. If you manage this resource, check the application's logs."; // no auto-retry for these
      } else {
        states = [['warning', 'Unknown'], ['ok', 'Connected'], ['warning', 'Unknown']];
      }
    }

    ['client-status-card', 'network-status-card', 'server-status-card'].forEach((id, i) => {
      const $el = document.getElementById(id);
      $el.dataset.state = states[i][0];
      $el.querySelectorAll('.status-text').forEach(($t) => $t.innerText = states[i][1]);
    });

    // colour each hop by the worse of the two ends it connects
    const rank = { ok: 0, warning: 1, error: 2 };
    ['client-status-card', 'network-status-card'].forEach((id, i) => {
      const [a, b] = [states[i][0], states[i + 1][0]];
      document.getElementById(id).dataset.link = rank[a] >= rank[b] ? a : b;
    });

    const setReason = (selector, text) => {
      document.querySelectorAll(selector).forEach(($el) => {
        if (typeof text === 'string' && text.length > 0) {
          $el.querySelectorAll('.description').forEach(($d) => $d.innerText = text);
        } else {
          $el.remove();
        }
      });
    };

    setReason('.what-happened', whatHappened);
    setReason('.what-can-i-do', whatToDo);
  })();

  // copy buttons for the metadata values (same behaviour as the dashboard's CopyToClipboard)
  (() => {
    const copyText = async (text) => {
      if (navigator.clipboard && window.isSecureContext) {
        try {
          return await navigator.clipboard.writeText(text);
        } catch (e) {
          // permission denied or document not focused: use the fallback below
        }
      }
      // fallback for plain-http pages, where the async clipboard API is not available
      const $ta = document.createElement('textarea');
      $ta.value = text;
      $ta.style.position = 'fixed';
      $ta.style.opacity = '0';
      document.body.appendChild($ta);
      $ta.select();
      const ok = document.execCommand('copy');
      $ta.remove();
      if (!ok) throw new Error('copy failed');
    };

    document.querySelectorAll('.meta dd code').forEach(($code) => {
      const $btn = document.createElement('button');
      $btn.type = 'button';
      $btn.className = 'copy';
      $btn.title = 'Copy';
      $btn.setAttribute('aria-label', 'Copy');
      $btn.innerHTML =
        '<svg class="i-copy" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>' +
        '<svg class="i-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';

      let timer;
      $btn.addEventListener('click', async () => {
        try {
          await copyText($code.innerText.trim());
          $btn.classList.add('copied');
          clearTimeout(timer);
          timer = setTimeout(() => $btn.classList.remove('copied'), 2000);
        } catch (e) {
          // clipboard failures stay silent, like in the dashboard
        }
      });

      $code.before($btn);
    });
  })();
</script>

</body>
</html>
`;
