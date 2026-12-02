CREATE DATABASE IF NOT EXISTS weekly_nav
  DEFAULT CHARACTER SET utf8mb4
  DEFAULT COLLATE utf8mb4_unicode_ci;

USE weekly_nav;

CREATE TABLE IF NOT EXISTS site_auth (
  username VARCHAR(64) NOT NULL PRIMARY KEY,
  password_md5 CHAR(32) NOT NULL COMMENT '密码 MD5，由 MySQL MD5() 写入与核对',
  active TINYINT(1) NOT NULL DEFAULT 1,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 初始密码不写死在这里。服务启动时会用环境变量 SITE_PASSWORD 执行：
--   INSERT IGNORE INTO site_auth (username, password_md5, active)
--   VALUES ('weekly', MD5('<SITE_PASSWORD>'), 1);
-- 需要手工初始化时，把下面占位符替换成实际密码再执行：
-- INSERT IGNORE INTO site_auth (username, password_md5, active)
-- VALUES ('weekly', MD5('<SITE_PASSWORD>'), 1);

CREATE TABLE IF NOT EXISTS auth_sessions (
  token CHAR(64) NOT NULL PRIMARY KEY,
  username VARCHAR(64) NOT NULL,
  expires_at DATETIME NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_auth_sessions_expire (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS source_cache (
  id VARCHAR(64) NOT NULL PRIMARY KEY,
  content MEDIUMTEXT NOT NULL,
  source VARCHAR(64) NOT NULL DEFAULT '',
  fetched_at DATETIME NOT NULL,
  INDEX idx_source_cache_fetched (fetched_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS translation_cache (
  cache_key CHAR(32) NOT NULL PRIMARY KEY,
  langpair VARCHAR(32) NOT NULL,
  source_text TEXT NOT NULL,
  translated_text MEDIUMTEXT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
