# Authentication with Inertia and Svelte

Give the [Inertia starter](/guide/inertia) a login form and a private account page. PHP verifies the password, keeps the session in Redis and sets an HttpOnly cookie. Svelte receives the account email and the URL for signing out. The session secret stays out of page props and JavaScript.

| Route | Result |
|---|---|
| `GET /login` | Render the Svelte form and issue the starter's CSRF cookie. |
| `POST /login` | Check the password, start a session and redirect to `/account`. |
| `GET /account` | Show the current account or redirect a guest to `/login`. |
| `POST /logout` | Revoke the session, expire the cookie and redirect to `/login`. |

The home page and tasks stay public. For an API client that sends a bearer token, use [API Authentication](/guide/authentication).

## Set up the project

Start with [Inertia Svelte Skeleton v2.3.0](https://github.com/SoloPHP/Inertia-Svelte-Skeleton) or later. This example uses PHP 8.4+, Composer, Node.js 24, `pdo_sqlite`, `mbstring` and the PHP `redis` extension. Use a standalone Redis 6.0+ instance. If you already have a project, run just the last command from its root.

```bash
composer create-project solophp/inertia-svelte-skeleton my-app
cd my-app
npm install
composer require "solophp/auth:^1.0" "ext-redis:*"
```

Keep the generated `APP_KEY` and the default SQLite configuration. The example connects to a dedicated Redis instance on `127.0.0.1:6379`. For a disposable local instance, you can run this in a separate terminal.

```bash
docker run --rm -p 127.0.0.1:6379:6379 redis:7-alpine
```

## Create a local account

Create `database/migrations/2026_12_30_000001_create_auth_users.php`. A session identifies the account by its permanent ID, so changing an email won't change the session owner.

```php
<?php

declare(strict_types=1);

use Doctrine\DBAL\Connection;

return static function (Connection $db): void {
    $db->executeStatement(
        'CREATE TABLE auth_users (
            id TEXT PRIMARY KEY NOT NULL,
            email TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            active INTEGER NOT NULL DEFAULT 1
        )'
    );
};
```

Create `bin/demo-user.php` to generate a local account. Each run prints a new email and password once. Keep these credentials on your machine and remove the script before deployment.

```php
<?php

declare(strict_types=1);

use Doctrine\DBAL\Connection;
use Solo\Auth\Passwords;
use Solo\Dotenv\Dotenv;

$app = require __DIR__ . '/../bootstrap/app.php';
if (PHP_SAPI !== 'cli' || Dotenv::string('APP_ENV') !== 'local') {
    throw new RuntimeException('Run this only in the local demo.');
}

$email = bin2hex(random_bytes(6)) . '@example.com';
$password = bin2hex(random_bytes(16));
$app->container->get(Connection::class)->insert('auth_users', [
    'id' => bin2hex(random_bytes(16)),
    'email' => $email,
    'password_hash' => (new Passwords())->hash($password),
]);

echo $email, PHP_EOL, $password, PHP_EOL;
```

```bash
composer migrate
php bin/demo-user.php
```

## Keep the cookies separate

The starter already uses `XSRF-TOKEN` for CSRF protection and a signed cookie for flash messages and form errors. Leave `CsrfMiddleware` in `config/middleware.php` so both login and logout require the matching `X-XSRF-TOKEN` header. The Inertia client sends it with same-origin form submissions.

Create `src/Auth/SessionCookie.php` for the session secret. Use `withAddedHeader()` to keep the other `Set-Cookie` headers on the same response.

```php
<?php

declare(strict_types=1);

namespace App\Auth;

use Psr\Http\Message\ResponseInterface;
use Solo\Dotenv\Dotenv;

final class SessionCookie
{
    public static function name(): string
    {
        return Dotenv::string('APP_ENV') === 'local' ? 'solo_local' : '__Host-solo';
    }

    public static function write(ResponseInterface $response, #[\SensitiveParameter] ?string $secret): ResponseInterface
    {
        $name = self::name();
        $cookie = $name . '=' . ($secret ?? '') . '; Path=/; HttpOnly; SameSite=Lax';
        if ($name === '__Host-solo') {
            $cookie .= '; Secure';
        }
        if ($secret === null) {
            $cookie .= '; Max-Age=0';
        }

        return $response->withAddedHeader('Set-Cookie', $cookie)->withHeader('Cache-Control', 'no-store');
    }
}
```

Use `APP_ENV=local` only on loopback. Outside local development, serve over HTTPS. The [`__Host-` prefix](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html#cookie-name-prefixes) requires `Secure`, `Path=/` and no `Domain`. The browser can drop this cookie when it closes. Redis enforces expiration independently.

## Redirect guests

Create `src/Auth/RedirectToLogin.php`. This PSR-15 handler runs when the session is missing, expired or revoked. It clears the stale cookie and tells Inertia to rotate the browser history key on the next page.

```php
<?php

declare(strict_types=1);

namespace App\Auth;

use Psr\Http\Message\ResponseFactoryInterface;
use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;
use Psr\Http\Server\RequestHandlerInterface;
use Solo\Inertia\Inertia;
use Solo\Router\UrlGenerator;

final readonly class RedirectToLogin implements RequestHandlerInterface
{
    public function __construct(
        private Inertia $inertia,
        private ResponseFactoryInterface $responses,
        private UrlGenerator $urls,
    ) {
    }

    public function handle(ServerRequestInterface $request): ResponseInterface
    {
        $response = $this->inertia->redirect(
            $request,
            $this->responses->createResponse(),
            $this->urls->generate('login'),
            clearHistory: true,
            status: 303,
        );

        return SessionCookie::write($response, null);
    }
}
```

## Register Auth

Create `src/Providers/AuthServiceProvider.php`. Login attempts and sessions use separate key prefixes. The same cookie reader serves the middleware and the sign-out action.

```php
<?php

declare(strict_types=1);

namespace App\Providers;

use App\Auth\RedirectToLogin;
use App\Auth\SessionCookie;
use Redis;
use RedisException;
use Solo\Auth\LoginAttempts;
use Solo\Auth\Passwords;
use Solo\Auth\RequestSecret;
use Solo\Auth\RequireSession;
use Solo\Auth\SessionPolicy;
use Solo\Auth\Sessions;
use Solo\Contracts\Container\WritableContainerInterface;
use Solo\Dotenv\Dotenv;
use Solo\RateLimiter\RedisRateLimiter;
use Solo\Tokens\RedisTokenStore;

final class AuthServiceProvider
{
    public function register(WritableContainerInterface $container): void
    {
        $container->set(Redis::class, static function (): Redis {
            $redis = new Redis();
            $host = Dotenv::string('AUTH_REDIS_HOST', '127.0.0.1');
            $port = Dotenv::int('AUTH_REDIS_PORT', 6379);
            if (!$redis->connect($host, $port, 2.0)) {
                throw new RedisException('Cannot connect to the session store');
            }

            return $redis;
        });

        $container->set(Passwords::class, static fn() => new Passwords());
        $container->set(RequestSecret::class, static fn() => RequestSecret::cookie(SessionCookie::name()));

        $container->set(LoginAttempts::class, static fn(WritableContainerInterface $c) => new LoginAttempts(
            new RedisRateLimiter($c->get(Redis::class), 'inertia:limits:'),
            'login:',
        ));

        $container->set(Sessions::class, static fn(WritableContainerInterface $c) => new Sessions(
            new RedisTokenStore($c->get(Redis::class), 'inertia:sessions:'),
            new SessionPolicy(idleSeconds: 1800, maxSeconds: 28800),
        ));

        $container->set(RequireSession::class, static fn(WritableContainerInterface $c) => new RequireSession(
            $c->get(Sessions::class),
            $c->get(RequestSecret::class),
            $c->get(RedirectToLogin::class),
        ));
    }
}
```

Add the provider at the end of the array in `config/providers.php`.

```php
return [
    HttpServiceProvider::class,
    LoggingServiceProvider::class,
    DatabaseServiceProvider::class,
    InputServiceProvider::class,
    InertiaServiceProvider::class,
    \App\Providers\AuthServiceProvider::class, // [!code ++]
];
```

The session expires after 30 minutes of inactivity or eight hours in total. Set `AUTH_REDIS_HOST` and `AUTH_REDIS_PORT` in `.env.local` if you use a different Redis address. See [limits and sessions](https://solophp.github.io/Auth/guide/details) for renewal and login limits.

## Handle login and logout

Create `src/Auth/AuthController.php`. The controller sends validation errors through an Inertia redirect so the login form can display them. It only sends the session secret in the HttpOnly cookie.

```php
<?php

declare(strict_types=1);

namespace App\Auth;

use App\Http\Exceptions\HttpException;
use Doctrine\DBAL\Connection;
use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;
use Solo\Auth\Exception\TooManyAttemptsException;
use Solo\Auth\LoginAttempts;
use Solo\Auth\Passwords;
use Solo\Auth\RequestSecret;
use Solo\Auth\Session;
use Solo\Auth\Sessions;
use Solo\Inertia\Inertia;
use Solo\Router\UrlGenerator;

final readonly class AuthController
{
    public function __construct(
        private Inertia $inertia,
        private UrlGenerator $urls,
        private Connection $db,
        private Passwords $passwords,
        private LoginAttempts $attempts,
        private Sessions $sessions,
        private RequestSecret $reader,
        private RedirectToLogin $guests,
    ) {
    }

    public function form(ServerRequestInterface $request, ResponseInterface $response): ResponseInterface
    {
        return $this->inertia->render($request, $response, 'Login', [
            'loginUrl' => $this->urls->generate('login.submit'),
        ])->withHeader('Cache-Control', 'no-store');
    }

    public function login(ServerRequestInterface $request, ResponseInterface $response): ResponseInterface
    {
        $body = $request->getParsedBody();
        $email = is_array($body) ? ($body['email'] ?? null) : null;
        $password = is_array($body) ? ($body['password'] ?? null) : null;
        $email = is_string($email) ? mb_strtolower(trim($email), 'UTF-8') : '';
        if (!filter_var($email, FILTER_VALIDATE_EMAIL) || !is_string($password) || $password === '') {
            return $this->reject($request, $response, 'Enter a valid email and password.');
        }

        $client = $request->getServerParams()['REMOTE_ADDR'] ?? null;
        if (!is_string($client) || $client === '') {
            throw new HttpException(503);
        }

        try {
            $this->attempts->take($email, $client);
        } catch (TooManyAttemptsException $e) {
            return $this->reject($request, $response, "Try again in {$e->retryAfter} seconds.");
        }

        $row = $this->db->fetchAssociative(
            'SELECT id, password_hash FROM auth_users WHERE email = ? AND active = 1',
            [$email],
        );
        $id = $row['id'] ?? null;
        $hash = $row['password_hash'] ?? null;
        if (!$this->passwords->verify($password, is_string($hash) ? $hash : null) || !is_string($id)) {
            return $this->reject($request, $response);
        }

        $this->attempts->clear($email, $client);
        $this->endCurrent($request);
        $secret = $this->sessions->start($id);

        $currentHash = $this->db->fetchOne(
            'SELECT password_hash FROM auth_users WHERE id = ? AND active = 1',
            [$id],
        );
        if ($currentHash !== $hash) {
            $this->sessions->end($secret);
            return $this->reject($request, $response);
        }

        $redirect = $this->inertia->redirect(
            $request,
            $response,
            $this->urls->generate('account'),
            clearHistory: true,
            status: 303,
        );

        return SessionCookie::write($redirect, $secret);
    }

    public function account(ServerRequestInterface $request, ResponseInterface $response): ResponseInterface
    {
        $session = $request->getAttribute(Session::class);
        if (!$session instanceof Session) {
            return $this->guests->handle($request);
        }

        $email = $this->db->fetchOne(
            'SELECT email FROM auth_users WHERE id = ? AND active = 1',
            [$session->subject],
        );
        if (!is_string($email)) {
            $this->endCurrent($request);
            return $this->guests->handle($request);
        }

        return $this->inertia->render($request, $response, 'Account', [
            'email' => $email,
            'logoutUrl' => $this->urls->generate('logout'),
        ], encryptHistory: true)->withHeader('Cache-Control', 'no-store');
    }

    public function logout(ServerRequestInterface $request, ResponseInterface $response): ResponseInterface
    {
        $this->endCurrent($request);

        return $this->guests->handle($request);
    }

    private function endCurrent(ServerRequestInterface $request): void
    {
        $secret = $this->reader->from($request);
        if ($secret !== null) {
            $this->sessions->end($secret);
        }
    }

    private function reject(
        ServerRequestInterface $request,
        ResponseInterface $response,
        string $message = 'The email or password is incorrect.',
    ): ResponseInterface {
        return $this->inertia->redirect(
            $request,
            $response,
            $this->urls->generate('login'),
            errors: ['email' => $message],
            status: 303,
        )->withHeader('Cache-Control', 'no-store');
    }
}
```

The login action counts attempts before looking up the account. It passes the password unchanged to `verify()`, including when the account has no matching hash. Unknown accounts, disabled accounts and incorrect passwords get the same message.

After starting the session, the controller checks the current password hash and account status again. This catches a [password reset during sign-in](https://solophp.github.io/Auth/guide/#issue-a-session). The account page checks the current account on every request.

## Wire the routes

Add the highlighted lines to `config/routes.php`. Keep any routes you've already added.

```php
use App\Auth\AuthController; // [!code ++]
use App\Home\HomeController;
use App\Task\TaskRoutes;
use Solo\Auth\RequireSession; // [!code ++]
use Solo\Router\RouteCollector;

return function (RouteCollector $r): void {
    $r->get('/', HomeController::class)->name('home');

    (new TaskRoutes())->register($r);

    $r->get('/login', [AuthController::class, 'form'])->name('login'); // [!code ++]
    $r->post('/login', [AuthController::class, 'login'])->name('login.submit'); // [!code ++]
    $r->get('/account', [AuthController::class, 'account'])->name('account')->middleware(RequireSession::class); // [!code ++]
    $r->post('/logout', [AuthController::class, 'logout'])->name('logout'); // [!code ++]
};
```

Only the account page needs a live session. Logout can clear an expired cookie too. Both POST routes still pass through `CsrfMiddleware`.

In `src/Http/Middleware/ErrorMiddleware.php`, insert this catch block immediately before `catch (Throwable $e)` in `process()`. If Redis fails, the client must be able to distinguish a failed logout from a successful one.

```php
catch (
    \RedisException |
    \Solo\RateLimiter\Exception\RateLimiterException |
    \Solo\Tokens\Exception\TokenStoreException
) {
    return $this->errorPage($request, 503);
}
```

## Build the Svelte pages

Create `resources/js/Pages/Login.svelte`. Inertia's `Form` sends the fields on submit. Its `errors` prop receives the message from the redirect. Reset the password field after an error and leave the email in place.

```svelte
<script>
    import { Form } from '@inertiajs/svelte'

    let { loginUrl } = $props()
</script>

<svelte:head>
    <title>Sign in</title>
</svelte:head>

<h1>Sign in</h1>

<Form action={loginUrl} method="post" class="card stack" resetOnError={['password']}>
    {#snippet children({ errors, processing })}
        <div>
            <label for="email">Email</label>
            <input id="email" name="email" type="email" autocomplete="username" required>
        </div>
        <div>
            <label for="password">Password</label>
            <input id="password" name="password" type="password" autocomplete="current-password" required>
        </div>
        {#if errors.email}
            <p class="field-error" role="alert">{errors.email}</p>
        {/if}
        <button type="submit" disabled={processing}>Sign in</button>
    {/snippet}
</Form>
```

Create `resources/js/Pages/Account.svelte`. Use a POST form for signing out so following a link or prefetching a page cannot end the session.

```svelte
<script>
    import { Form } from '@inertiajs/svelte'

    let { email, logoutUrl } = $props()
</script>

<svelte:head>
    <title>Your account</title>
</svelte:head>

<h1>Your account</h1>

<section class="card stack">
    <p>Signed in as <strong>{email}</strong></p>
    <Form action={logoutUrl} method="post">
        {#snippet children({ processing })}
            <button type="submit" disabled={processing}>Sign out</button>
        {/snippet}
    </Form>
</section>
```

The starter resolves the two page names automatically. Keep the current user out of the layout's `nav` prop. Inertia caches that prop across visits, so a change of account can leave it stale.

## Test the flow

Build the assets before opening the app. Run these commands from the project root.

```bash
composer check
npm run build
composer serve
```

1. Open `http://127.0.0.1:8000/account` in a private browser window. It should redirect to `/login`.
2. Enter the generated email and a wrong password. Check that the error appears and the password clears.
3. Enter the generated password. The browser should land on `/account` and display your email. Reload the page to check that the session survives another request.
4. Select **Sign out**. Visit `/account` again and confirm that you return to the login form.

If you see a page-expired message, open the app through the PHP server and use the same host throughout. Check that the browser returns the `XSRF-TOKEN` cookie and echoes it in the `X-XSRF-TOKEN` header. Keep [CSRF checks](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html#possible-csrf-vulnerabilities-in-login-forms) enabled on both forms.

## Before deployment

- Set `APP_ENV=production` and `APP_DEBUG=false`, keep `APP_KEY` private and use HTTPS. Configure the client IP through trusted proxies if the server sits behind a proxy.
- Deploy the PHP files and built assets together. Delete `storage/cache/routes.php` so the starter rebuilds the route cache.
- Use separate Redis prefixes for each deployment. Monitor storage failures and [retry failed revocations](https://solophp.github.io/Auth/guide/details#failures).
- Check authorization and ownership for every private resource. After committing a password reset or account suspension, revoke the account's sessions with `$sessions->endAll($userId)`.
- [History encryption](https://laravel.com/inertia/docs/history-encryption) protects saved page state in the current tab. Server-side revocation is what stops the next request. Avoid putting credentials, hashes or session secrets into props, flash data, logs or remembered form state.
