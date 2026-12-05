use serde_json::{Map, Value as JsonValue};
use sqlx::{sqlite::SqliteRow, Column, Row, Sqlite, TypeInfo, ValueRef};

pub(crate) fn bind_json_value<'q>(
    query: sqlx::query::Query<'q, Sqlite, sqlx::sqlite::SqliteArguments>,
    value: &'q JsonValue,
) -> sqlx::query::Query<'q, Sqlite, sqlx::sqlite::SqliteArguments> {
    match value {
        JsonValue::Null => query.bind(Option::<String>::None),
        JsonValue::Bool(b) => query.bind(*b),
        JsonValue::Number(n) => {
            if let Some(i) = n.as_i64() {
                query.bind(i)
            } else if let Some(u) = n.as_u64() {
                if u <= i64::MAX as u64 {
                    query.bind(u as i64)
                } else {
                    query.bind(u as f64)
                }
            } else if let Some(f) = n.as_f64() {
                query.bind(f)
            } else {
                query.bind(Option::<String>::None)
            }
        }
        JsonValue::String(s) => query.bind(s.as_str()),
        other => query.bind(other.to_string()),
    }
}

pub(crate) fn sqlite_row_to_json(row: &SqliteRow) -> Map<String, JsonValue> {
    let mut obj = Map::new();
    for (idx, col) in row.columns().iter().enumerate() {
        let name = col.name().to_string();
        let val_ref = match row.try_get_raw(idx) {
            Ok(v) => v,
            Err(_) => {
                obj.insert(name, JsonValue::Null);
                continue;
            }
        };

        if val_ref.is_null() {
            obj.insert(name, JsonValue::Null);
            continue;
        }

        let type_info = val_ref.type_info();
        let type_name = type_info.name();
        let json_val = match type_name {
            "NULL" => JsonValue::Null,
            "BOOLEAN" => row
                .try_get::<bool, _>(idx)
                .map(JsonValue::Bool)
                .unwrap_or(JsonValue::Null),
            "INTEGER" | "INT" | "INT4" | "INT8" | "BIGINT" => row
                .try_get::<i64, _>(idx)
                .map(JsonValue::from)
                .unwrap_or(JsonValue::Null),
            "REAL" | "FLOAT" | "DOUBLE" | "NUMERIC" => row
                .try_get::<f64, _>(idx)
                .ok()
                .and_then(serde_json::Number::from_f64)
                .map(JsonValue::Number)
                .unwrap_or(JsonValue::Null),
            "BLOB" => row
                .try_get::<Vec<u8>, _>(idx)
                .map(|bytes| JsonValue::Array(bytes.into_iter().map(JsonValue::from).collect()))
                .unwrap_or(JsonValue::Null),
            _ => {
                if let Ok(s) = row.try_get::<String, _>(idx) {
                    JsonValue::String(s)
                } else if let Ok(i) = row.try_get::<i64, _>(idx) {
                    JsonValue::from(i)
                } else if let Ok(f) = row.try_get::<f64, _>(idx) {
                    serde_json::Number::from_f64(f)
                        .map(JsonValue::Number)
                        .unwrap_or(JsonValue::Null)
                } else {
                    JsonValue::Null
                }
            }
        };
        obj.insert(name, json_val);
    }
    obj
}
