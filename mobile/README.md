# AKAZ Sports Hub — mobile app (Flutter)

The app for players, parents, venue managers and referees. It talks to the Platform API in the repository root, in English and Arabic (right-to-left).

## What it does

| Area | For | What it does |
| --- | --- | --- |
| Sign in | everyone | Email code (primary) or phone code; demo users when `DEV_LOGIN=true`. Stays signed in with a refresh token |
| Discover | players | Venues near a GCC city or "Near me" (GPS), filtered by sport |
| Venue, court, booking | players | Courts and prices, free slots, 15-minute hold, split pay with friends, cancel, "we are short of players" |
| My bookings, Invites | players | Upcoming and past bookings; ringer invitations to accept or decline |
| My rating (trophy icon) | players | Skill rating and how recent matches moved it |
| Academy (graduation-cap icon) | parents, players | Add a child, find a group, join, follow attendance and monthly fees |
| Gear shop (bag icon) | players | Order from a venue, pay, show the pickup code, cancel |
| Venue tab | venue managers | Bookings, courts and prices, closures, earnings, **Academy** groups and fees, **Shop** products and orders |
| Referee tab | referees | Create a match from a booking, auto-balance teams, record events offline, end the match |

Times are shown in the venue's time zone, and money is formatted from minor units with the right decimals for each currency (BHD and OMR have three).

## Run it

1. Start the backend from the repository root:

   ```
   docker compose up --build -d
   ```

2. From this `mobile` folder (not the repository root):

   ```
   flutter pub get
   flutter run -d windows --dart-define=API_BASE_URL=http://localhost:3000
   ```

   Sign in with your email: the code appears in the API log (`docker compose logs api --tail 30`). Or set `DEV_LOGIN=true` in `.env` to pick a demo user.

### Android emulator

Start an emulator from Android Studio (**Device Manager → ▶**), then `flutter run`. The app reaches the backend at `http://10.0.2.2:3000`, which is how the emulator addresses your computer. To use another address:

```
flutter run --dart-define=API_BASE_URL=http://192.168.1.20:3000
```

A physical phone needs the computer's network address, and the API port opened beyond `127.0.0.1` in `docker-compose.yml`. Plain `http://` works only in debug builds (`android/app/src/debug/AndroidManifest.xml`); release builds need HTTPS.

## Payments

With `PAYMENT_PROVIDER=mock` the Pay button (for bookings and for shop orders) opens a test sheet: choose **Payment succeeds** or **Payment fails** and the app plays the provider's part. With Tap or Checkout.com it opens the provider's hosted payment page in the browser, and the app refreshes when you come back. The shop's Pay and the booking's Pay both work this way.

## Checks

```
flutter analyze
flutter test
```

## Not in this version

- **Push notifications**, a deep link back from the payment page (`akaz://payment-complete`), and app-store builds.
- **Protected token storage.** Sign-in tokens are kept in ordinary app storage (`lib/util/token_store.dart`). Before a phone release, replace it with the system keychain or keystore. Only that file and the default in `Session` change.
- **Native Arabic review.** The Arabic text has not been read by a native speaker yet.
- **Referee console** is English-only and football-only.
