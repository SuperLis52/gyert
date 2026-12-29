// Network only. Never cache messages, account pages or key material.
self.addEventListener("fetch", (event) => {
  if (event.request.mode === "navigate" && event.request.method === "GET")
    event.respondWith(
      fetch(event.request)
        .catch(async () => {
          await new Promise((resolve) => self.setTimeout(resolve, 1500));
          return fetch(event.request);
        })
        .catch(
          () =>
            new Response(
              '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Gyert</title><h1>Gyert</h1><p>Сайт не ответил после двух попыток. Попробуйте другую сеть или повторите вход через минуту.</p><a href="">Подключиться снова</a></html>',
              {
                headers: {
                  "Content-Type": "text/html; charset=utf-8",
                  "Cache-Control": "no-store",
                },
              },
            ),
        ),
    );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      const page = windows.find((w) => new URL(w.url).pathname === "/");
      if (page) return page.focus();
      return self.clients.openWindow("/");
    })(),
  );
});
