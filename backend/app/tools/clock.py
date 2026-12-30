from datetime import datetime, timezone as dt_timezone, timedelta
import zoneinfo
from typing import Optional, Dict, Any, Literal
from pydantic import BaseModel, Field
from app.orchestrator.registry import tool_registry

TIMEZONE_ALIASES = {
    "ist": "Asia/Kolkata",
    "india": "Asia/Kolkata",
    "delhi": "Asia/Kolkata",
    "mumbai": "Asia/Kolkata",
    "utc": "UTC",
    "gmt": "GMT",
    "est": "America/New_York",
    "edt": "America/New_York",
    "new york": "America/New_York",
    "nyc": "America/New_York",
    "cst": "America/Chicago",
    "cdt": "America/Chicago",
    "chicago": "America/Chicago",
    "mst": "America/Denver",
    "mdt": "America/Denver",
    "pst": "America/Los_Angeles",
    "pdt": "America/Los_Angeles",
    "california": "America/Los_Angeles",
    "san francisco": "America/Los_Angeles",
    "la": "America/Los_Angeles",
    "london": "Europe/London",
    "uk": "Europe/London",
    "bst": "Europe/London",
    "paris": "Europe/Paris",
    "berlin": "Europe/Berlin",
    "tokyo": "Asia/Tokyo",
    "japan": "Asia/Tokyo",
    "jst": "Asia/Tokyo",
    "beijing": "Asia/Shanghai",
    "china": "Asia/Shanghai",
    "singapore": "Asia/Singapore",
    "sydney": "Australia/Sydney",
    "australia": "Australia/Sydney",
    "aest": "Australia/Sydney",
    "dubai": "Asia/Dubai",
    "uae": "Asia/Dubai",
}

def resolve_timezone(tz_name: Optional[str]) -> zoneinfo.ZoneInfo:
    if not tz_name or not tz_name.strip() or tz_name.strip().lower() in {"local", "default"}:
        try:
            sys_tz = datetime.now().astimezone().tzinfo
            if isinstance(sys_tz, zoneinfo.ZoneInfo):
                return sys_tz
            tz_str = str(sys_tz)
            if tz_str.lower() in TIMEZONE_ALIASES:
                return zoneinfo.ZoneInfo(TIMEZONE_ALIASES[tz_str.lower()])
            return zoneinfo.ZoneInfo(tz_str)
        except Exception:
            return zoneinfo.ZoneInfo("Asia/Kolkata")
    
    clean = tz_name.strip().lower()
    canonical = TIMEZONE_ALIASES.get(clean, tz_name.strip())
    try:
        return zoneinfo.ZoneInfo(canonical)
    except Exception:
        # Fallback to local timezone if lookup fails
        try:
            return zoneinfo.ZoneInfo("Asia/Kolkata")
        except Exception:
            return zoneinfo.ZoneInfo("UTC")

class ClockInput(BaseModel):
    timezone: Optional[str] = Field(default="local", description="IANA name or alias, e.g. local, Asia/Kolkata, UTC, IST.")
    operation: Literal["now", "convert", "offset", "diff"] = Field(
        default="now",
        description="now: current time. convert: to target_timezone. offset: base_date + days_offset. diff: target_date minus base_date."
    )
    target_timezone: Optional[str] = Field(default=None, description="Timezone to convert to (convert).")
    base_date: Optional[str] = Field(default=None, description="ISO date or YYYY-MM-DD (offset, diff).")
    target_date: Optional[str] = Field(default=None, description="Second date (diff).")
    days_offset: Optional[int] = Field(default=None, description="Days to add; negative subtracts (offset).")

@tool_registry.register(
    name="clock",
    description="Current date and time, timezone conversion and date math.",
    parameters_model=ClockInput,
    is_safe=True,
    timeout_seconds=3.0
)
async def clock(
    timezone: str = "UTC",
    operation: str = "now",
    target_timezone: Optional[str] = None,
    base_date: Optional[str] = None,
    target_date: Optional[str] = None,
    days_offset: Optional[int] = None,
    **kwargs
) -> Dict[str, Any]:
    tz = resolve_timezone(timezone)
    now_utc = datetime.now(dt_timezone.utc)
    now_tz = now_utc.astimezone(tz)

    if operation == "convert" and target_timezone:
        target_tz = resolve_timezone(target_timezone)
        source_time = now_tz
        if base_date:
            try:
                parsed = datetime.fromisoformat(base_date.replace("Z", "+00:00"))
                source_time = parsed if parsed.tzinfo else parsed.replace(tzinfo=tz)
            except ValueError:
                return {"error": f"Invalid base_date '{base_date}'. Expected ISO format (e.g. '2026-01-15T10:30:00')."}
        
        converted = source_time.astimezone(target_tz)
        return {
            "source_timezone": str(tz),
            "source_time": source_time.isoformat(),
            "target_timezone": str(target_tz),
            "target_time": converted.isoformat(),
            "formatted": converted.strftime("%A, %B %d, %Y, %I:%M:%S %p %Z"),
            "time_difference_hours": (converted.utcoffset() - source_time.utcoffset()).total_seconds() / 3600.0
        }

    elif operation == "offset" and days_offset is not None:
        start_dt = now_tz
        if base_date:
            try:
                parsed = datetime.fromisoformat(base_date.replace("Z", "+00:00"))
                start_dt = parsed if parsed.tzinfo else parsed.replace(tzinfo=tz)
            except ValueError:
                try:
                    start_dt = datetime.strptime(base_date, "%Y-%m-%d").replace(tzinfo=tz)
                except ValueError:
                    return {"error": f"Invalid base_date '{base_date}'. Expected YYYY-MM-DD or ISO format."}

        target_dt = start_dt + timedelta(days=days_offset)
        return {
            "base_date": start_dt.strftime("%Y-%m-%d"),
            "days_offset": days_offset,
            "result_date": target_dt.strftime("%Y-%m-%d"),
            "day_of_week": target_dt.strftime("%A"),
            "formatted": target_dt.strftime("%A, %B %d, %Y (%Z)")
        }

    elif operation == "diff" and base_date and target_date:
        try:
            d1 = datetime.fromisoformat(base_date.replace("Z", "+00:00"))
            d2 = datetime.fromisoformat(target_date.replace("Z", "+00:00"))
            if d1.tzinfo is None:
                d1 = d1.replace(tzinfo=tz)
            if d2.tzinfo is None:
                d2 = d2.replace(tzinfo=tz)
            diff = d2 - d1
            return {
                "date_1": base_date,
                "date_2": target_date,
                "days_difference": diff.days,
                "total_seconds": diff.total_seconds(),
                "formatted_difference": f"{abs(diff.days)} days {'later' if diff.days >= 0 else 'earlier'}"
            }
        except Exception as e:
            return {"error": f"Failed to calculate date difference: {str(e)}"}

    # Default: "now"
    year = now_tz.year
    is_leap = (year % 4 == 0 and year % 100 != 0) or (year % 400 == 0)

    return {
        "status": "success",
        "datetime_iso": now_tz.isoformat(),
        "date": now_tz.strftime("%Y-%m-%d"),
        "time": now_tz.strftime("%H:%M:%S"),
        "day_of_week": now_tz.strftime("%A"),
        "timezone": str(tz),
        "utc_offset": now_tz.strftime("%z"),
        "formatted": now_tz.strftime("%A, %B %d, %Y, %I:%M:%S %p %Z"),
        "unix_timestamp": int(now_tz.timestamp()),
        "day_of_year": now_tz.timetuple().tm_yday,
        "is_leap_year": is_leap
    }
