-- PURPOSE: Attendance & Leave Policy: a full day needs 9 hours of work and a half day 4.5 hours (reporting time stays 9:30 AM).
UPDATE schedule_shifts SET required_minutes = 540, half_day_minutes = 270
WHERE id = '6f1d0c1e-5a52-4f0e-9a39-0a1b8f3c2d01';
