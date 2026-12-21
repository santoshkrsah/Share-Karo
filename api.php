<?php
// Helps two browsers find each other. Files never come here: they go straight from
// one browser to the other (WebRTC). This only keeps a list of open pages and passes
// on the short messages that set up a connection.
require_once __DIR__ . '/../link-shortener/config.php'; // the site's one secret file: database details

const LISTED = 70;    // seconds without a sign of life before a device leaves the list
const KEPT = 900;     // seconds before a device, its code and its pairs are forgotten
const MESSAGE = 90;   // seconds a message waits to be picked up

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

function out(int $status, array $data): never {
    http_response_code($status);
    echo json_encode($data, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE);
    exit;
}

function create_tables(PDO $pdo): void {
    $end = ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
    $pdo->exec('CREATE TABLE IF NOT EXISTS share_devices (
        id CHAR(32) NOT NULL PRIMARY KEY, secret CHAR(64) NOT NULL, name VARCHAR(40) NOT NULL, kind VARCHAR(40) NOT NULL,
        net CHAR(64) NOT NULL, code CHAR(6) NOT NULL UNIQUE, seen INT UNSIGNED NOT NULL, KEY (net), KEY (seen)' . $end);
    $pdo->exec('CREATE TABLE IF NOT EXISTS share_pairs (
        a CHAR(32) NOT NULL, b CHAR(32) NOT NULL, made INT UNSIGNED NOT NULL, PRIMARY KEY (a, b), KEY (b)' . $end);
    $pdo->exec('CREATE TABLE IF NOT EXISTS share_messages (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, to_id CHAR(32) NOT NULL, from_id CHAR(32) NOT NULL,
        data MEDIUMTEXT NOT NULL, made INT UNSIGNED NOT NULL, KEY (to_id), KEY (made)' . $end);
    $pdo->exec('CREATE TABLE IF NOT EXISTS share_tries (
        net CHAR(64) NOT NULL, made INT UNSIGNED NOT NULL, KEY (net), KEY (made)' . $end);
}

// Devices behind the same router share one internet address (for IPv6, its first half).
// Only a keyed hash of it is stored.
function network(): string {
    $raw = (string)@inet_pton($_SERVER['REMOTE_ADDR'] ?? '');
    if (strlen($raw) === 16) {
        $mapped = str_repeat("\0", 10) . "\xff\xff";
        $raw = str_starts_with($raw, $mapped) ? substr($raw, 12) : substr($raw, 0, 8);
    }
    return hash_hmac('sha256', $raw, DB_PASS);
}

function run(PDO $pdo, string $sql, array $values = []): PDOStatement {
    $statement = $pdo->prepare($sql);
    $statement->execute($values);
    return $statement;
}

function text(array $in, string $key, int $max): string {
    $value = is_string($in[$key] ?? null) ? $in[$key] : '';
    $value = preg_replace('/[\p{C}\s]+/u', ' ', $value) ?? '';
    return trim(preg_replace('/^(.{0,' . $max . '}).*$/us', '$1', $value) ?? '');
}

function handle(PDO $pdo, array $in): never {
    $id = $in['id'] ?? '';
    $key = $in['key'] ?? '';
    foreach ([$id, $key] as $value) {
        if (!is_string($value) || !preg_match('/^[a-f0-9]{32}$/D', $value)) out(400, ['error' => 'Bad request.']);
    }
    $now = time();
    $net = network();
    $secret = hash('sha256', $key);
    $me = run($pdo, 'SELECT secret, code FROM share_devices WHERE id = ?', [$id])->fetch();
    if ($me && !hash_equals($me['secret'], $secret)) out(403, ['error' => 'Bad request.']);
    $action = $in['do'] ?? '';

    if ($action === 'poll') {
        $name = text($in, 'name', 24) ?: 'Unnamed device';
        $kind = text($in, 'kind', 40);
        if ($me) {
            run($pdo, 'UPDATE share_devices SET name = ?, kind = ?, net = ?, seen = ? WHERE id = ?', [$name, $kind, $net, $now, $id]);
            $code = $me['code'];
        } else {
            // A good moment to tidy up: a new page has opened.
            run($pdo, 'DELETE FROM share_devices WHERE seen < ?', [$now - KEPT]);
            run($pdo, 'DELETE FROM share_messages WHERE made < ?', [$now - MESSAGE]);
            run($pdo, 'DELETE FROM share_tries WHERE made < ?', [$now - 600]);
            run($pdo, 'DELETE p FROM share_pairs p LEFT JOIN share_devices x ON x.id = p.a LEFT JOIN share_devices y ON y.id = p.b
                WHERE x.id IS NULL OR y.id IS NULL');
            if (run($pdo, 'SELECT COUNT(*) FROM share_devices WHERE net = ?', [$net])->fetchColumn() >= 60) {
                out(429, ['error' => 'Too many devices on this network. Try again in 15 minutes.']);
            }
            for ($try = 0; ; $try++) {
                $code = (string)random_int(100000, 999999);
                try {
                    run($pdo, 'INSERT INTO share_devices (id, secret, name, kind, net, code, seen) VALUES (?, ?, ?, ?, ?, ?, ?)',
                        [$id, $secret, $name, $kind, $net, $code, $now]);
                    break;
                } catch (PDOException $e) {
                    if ($e->getCode() !== '23000' || $try >= 5) throw $e; // 23000: that code is taken
                }
            }
        }
        $devices = run($pdo, 'SELECT d.id, d.name, d.kind, d.net = ? AS near FROM share_devices d
            LEFT JOIN share_pairs p ON p.a = ? AND p.b = d.id
            WHERE d.id <> ? AND d.seen > ? AND (d.net = ? OR p.a IS NOT NULL) ORDER BY d.name, d.id LIMIT 30',
            [$net, $id, $id, $now - LISTED, $net])->fetchAll();
        $messages = run($pdo, 'SELECT m.id, m.data, d.id AS sender, d.name, d.kind, d.net = ? AS near
            FROM share_messages m JOIN share_devices d ON d.id = m.from_id
            WHERE m.to_id = ? AND m.made >= ? ORDER BY m.id LIMIT 20', [$net, $id, $now - MESSAGE])->fetchAll();
        if ($messages) run($pdo, 'DELETE FROM share_messages WHERE to_id = ? AND id <= ?', [$id, end($messages)['id']]);
        $device = fn($d, $key) => ['id' => $d[$key], 'name' => $d['name'], 'kind' => $d['kind'], 'near' => (bool)$d['near']];
        out(200, [
            'code' => $code,
            'devices' => array_map(fn($d) => $device($d, 'id'), $devices),
            'messages' => array_map(fn($m) => ['data' => $m['data'], 'from' => $device($m, 'sender')], $messages),
        ]);
    }

    if (!$me) out(409, ['error' => 'Reload the page and try again.']);

    if ($action === 'send') {
        $to = is_string($in['to'] ?? null) ? $in['to'] : '';
        $data = is_string($in['data'] ?? null) ? $in['data'] : '';
        if ($data === '' || strlen($data) > 60000) out(400, ['error' => 'Bad request.']);
        // Only to a device on the same network, or one joined by code.
        $known = run($pdo, 'SELECT d.id FROM share_devices d LEFT JOIN share_pairs p ON p.a = ? AND p.b = d.id
            WHERE d.id = ? AND (d.net = ? OR p.a IS NOT NULL)', [$id, $to, $net])->fetch();
        if (!$known) out(404, ['error' => 'That device is no longer here.']);
        if (run($pdo, 'SELECT COUNT(*) FROM share_messages WHERE to_id = ? AND made >= ?', [$to, $now - MESSAGE])->fetchColumn() >= 40) {
            out(429, ['error' => 'That device is busy. Try again in a minute.']);
        }
        run($pdo, 'INSERT INTO share_messages (to_id, from_id, data, made) VALUES (?, ?, ?, ?)', [$to, $id, $data, $now]);
        out(200, ['ok' => true]);
    }

    if ($action === 'join') {
        $code = is_string($in['code'] ?? null) ? $in['code'] : '';
        // Wrong codes are counted, so that nobody can try them all.
        if (run($pdo, 'SELECT COUNT(*) FROM share_tries WHERE net = ? AND made > ?', [$net, $now - 600])->fetchColumn() >= 15) {
            out(429, ['error' => 'Too many wrong codes. Try again in 10 minutes.']);
        }
        $other = run($pdo, 'SELECT id, name FROM share_devices WHERE code = ? AND seen > ?', [$code, $now - LISTED])->fetch();
        if (!$other) {
            run($pdo, 'INSERT INTO share_tries (net, made) VALUES (?, ?)', [$net, $now]);
            out(404, ['error' => 'No device has this code. Check the number, and keep Share Karo open on the other device.']);
        }
        if ($other['id'] === $id) out(400, ['error' => 'That is the code of this device. Type the code shown on the other one.']);
        run($pdo, 'INSERT IGNORE INTO share_pairs (a, b, made) VALUES (?, ?, ?), (?, ?, ?)', [$id, $other['id'], $now, $other['id'], $id, $now]);
        out(200, ['name' => $other['name']]);
    }

    if ($action === 'leave') {
        run($pdo, 'UPDATE share_devices SET seen = ? WHERE id = ?', [$now - LISTED, $id]);
        out(200, ['ok' => true]);
    }
    out(400, ['error' => 'Bad request.']);
}

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') out(405, ['error' => 'Bad request.']);
$in = json_decode((string)file_get_contents('php://input', false, null, 0, 100000), true);
if (!is_array($in)) out(400, ['error' => 'Bad request.']);
try {
    $pdo = new PDO('mysql:host=' . DB_HOST . ';dbname=' . DB_NAME . ';charset=utf8mb4', DB_USER, DB_PASS,
        [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC]);
    try {
        handle($pdo, $in);
    } catch (PDOException $e) {
        if ($e->getCode() !== '42S02') throw $e; // 42S02: first use, no tables yet
        create_tables($pdo);
        handle($pdo, $in);
    }
} catch (Throwable $e) {
    out(500, ['error' => 'Server error. Try again in a minute.']);
}
