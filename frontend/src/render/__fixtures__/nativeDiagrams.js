export const SIGN_IN = `~~~diagram flow
title: Sign-in flow
node | open | Open app
node | session | Has session? | decision | | A valid session opens the dashboard. Otherwise the user needs to sign in.
node | signin | Sign in
node | dashboard | Dashboard | outcome
edge | open | session
edge | session | dashboard | Yes
edge | session | signin | No
edge | signin | dashboard
~~~`;

export const CHAT_ARCHITECTURE = `~~~diagram architecture
title: Chat architecture
group | backend | Aryama backend
node | browser | Chat client
node | api | Chat API | step | backend
node | router | Model router | decision | backend | Routes the request to the selected model and emits response events.
node | provider | Model provider | external
node | stream | Reply stream | outcome
edge | browser | api
edge | api | router
edge | router | provider
edge | router | stream
~~~`;
