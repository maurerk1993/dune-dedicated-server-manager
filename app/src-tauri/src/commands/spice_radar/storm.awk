# Project only a timestamp and the supplied server/dimension from an exact
# ordinary storm start. Unreal's fixed-width UTC timestamp sorts lexically.
# Requests, verbose schedules, Coriolis, and player text are not evidence.
BEGIN {
    wanted = "LogSandStorm: Log: Sandstorm BeginPlay on [DeepDesert] Server " part " Dimension " dim
}
{
    msg = $0
    sub(/\r$/, "", msg)
    sub(/^[[:blank:]]*/, "", msg)
    if (!match(msg, /^\[[0-9][0-9][0-9][0-9]\.[0-9][0-9]\.[0-9][0-9]-[0-9][0-9]\.[0-9][0-9]\.[0-9][0-9]:[0-9][0-9][0-9]\]/)) next
    stamp = substr(msg, 2, RLENGTH - 2)
    msg = substr(msg, RLENGTH + 1)
    sub(/^\[[[:blank:]0-9]+\]/, "", msg)
    sub(/^[[:blank:]]*/, "", msg)
    if (msg == wanted && stamp > newest) newest = stamp
}
END {
    if (newest != "") print "storm-start", newest, part, dim
}
