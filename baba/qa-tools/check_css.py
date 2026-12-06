# Tailwind v4: CSS outside @layer beats every utility class, so text-*/bg-* classes silently stop working.
import glob, re, sys
root = sys.argv[1] if len(sys.argv) > 1 else "out"
found = []
for f in glob.glob(f"{root}/_next/static/**/*.css", recursive=True):
    css = re.sub(r"/\*.*?\*/", "", open(f, encoding="utf-8").read(), flags=re.S)
    i, depth, start, top = 0, 0, 0, []
    while i < len(css):
        c = css[i]
        if c == "{":
            if depth == 0: top.append(css[start:i].strip())
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0: start = i + 1
        elif c == ";" and depth == 0: start = i + 1
        i += 1
    for sel in top:
        if sel.startswith(("@layer", "@font-face", "@keyframes", "@property", "@-webkit-keyframes", ":root")): continue
        found.append(sel[:100])
if found:
    print("CSS outside @layer (it overrides Tailwind classes). Move these rules into @layer base or @layer components in globals.css:")
    for s in found: print("  -", s)
    sys.exit(1)
print("CSS layers OK")
