# OpenAI meeting news alerts

The **OpenAI meeting news alerts** workflow checks the [official OpenAI News RSS feed](https://openai.com/news/rss.xml) daily at 7:00 am Australia/Brisbane. It matches the title and feed description, ignoring case, and sends matching posts through the Matrix Sender workflow. It does not inspect the full article, so it can miss topics mentioned only in the article body. The feed contains a limited set of recent posts, so a prolonged outage can also result in missed posts.

The keyword patterns cover:

- Google Meet and GMeet.
- Video, virtual, online or remote meetings, calls and conferences.
- Meeting or call recordings, transcripts, transcription, notes and summaries; recording, transcribing or summarising meetings or calls.
- Meeting or call assistants, recorders, note-takers and captions.
- Zoom, Microsoft Teams and Webex.

These are text matches, so some unrelated mentions may be included. The `OpenAI Meeting News` n8n data table stores each delivered article's feed ID, URL, title, publication time, first-seen time and Matrix event ID. It checks the ID before sending and records it only after successful delivery. The Matrix request ID also makes retries idempotent. Existing matching posts in the feed may be delivered on the first scheduled run.

The workflow definition is in `src/openai/openai-meeting-news-workflow.json`. A sample labelled “Preview” was sent during setup; its sample ID is retained in the table and does not match real feed articles.
