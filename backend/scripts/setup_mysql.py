"""One-time setup: create az_platform DB + dedicated az_app MySQL user.

Run: python scripts/setup_mysql.py
"""
import secrets
import string
import os

import pymysql

ROOT_PASSWORD = os.environ['MYSQL_ROOT_PASSWORD']
DB_NAME = os.environ.get('DB_NAME', 'az_platform')
USER_NAME = os.environ.get('DB_USER', 'az_app')

pw = ''.join(secrets.choice(string.ascii_letters + string.digits) for _ in range(24))

conn = pymysql.connect(
    host='127.0.0.1', port=3306, user='root', password=ROOT_PASSWORD, charset='utf8mb4',
)
with conn.cursor() as cur:
    cur.execute(
        f'CREATE DATABASE IF NOT EXISTS {DB_NAME} '
        'CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci'
    )
    cur.execute(f"CREATE USER IF NOT EXISTS '{USER_NAME}'@'localhost' IDENTIFIED BY %s", (pw,))
    cur.execute(f"CREATE USER IF NOT EXISTS '{USER_NAME}'@'127.0.0.1' IDENTIFIED BY %s", (pw,))
    cur.execute(f"GRANT ALL PRIVILEGES ON {DB_NAME}.* TO '{USER_NAME}'@'localhost'")
    cur.execute(f"GRANT ALL PRIVILEGES ON {DB_NAME}.* TO '{USER_NAME}'@'127.0.0.1'")
    cur.execute('FLUSH PRIVILEGES')
    cur.execute('SELECT VERSION()')
    print('MySQL version:', cur.fetchone()[0])
conn.close()

with open('db_user_credentials.txt', 'w') as f:
    f.write(f'user={USER_NAME}\npassword={pw}\ndatabase={DB_NAME}\n')

print(f'Database {DB_NAME} ready.')
print(f'User {USER_NAME} created (password saved to db_user_credentials.txt).')
