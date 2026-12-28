# Публикации через Gyert Bot API

Владелец публичной группы или канала открывает «Боты», выбирает своего бота и нажимает «Выпустить ключ Bot API». Скопируйте ключ сразу и сохраните в секрете на сервере в переменной GYERT_BOT_TOKEN. Каждый новый выпуск отключает прошлый ключ. При утечке нажмите «Отозвать ключ».

Пример для Node.js. Вызывайте функцию из планировщика на своём сервере. Сохраните UUID публикации до первой попытки. При обрыве связи повторите запрос с тем же UUID и тем же текстом.

```js
async function publish(nonce, text) {
  const response = await fetch("https://gyert.ru/api/v1/bots/send", {
    method: "POST",
    headers: {
      Origin: "https://gyert.ru",
      "Content-Type": "application/json",
      "X-Gyert": "1",
      Authorization: "Bearer " + process.env.GYERT_BOT_TOKEN,
    },
    body: JSON.stringify({ nonce, text }),
  });
  if (!response.ok) throw Error(String(response.status));
  return (await response.json()).id;
}
```

Ключ разрешает только публикацию в чате этого бота. Видны имя бота и имя владельца. Текст до 2000 символов. Лимит общий для ботов чата, 20 запросов за окно ограничения. При 429 отложите попытку. При 401 проверьте ключ. При 409 проверьте, не использовали ли вы UUID с другим содержимым. Личные сообщения через API недоступны.
