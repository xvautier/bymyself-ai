"""Entry point for the self-contained Server release."""
import sys

if sys.version_info < (3, 11):
    sys.exit("BYMYSELF Server requires Python 3.11 or later.")

if sys.argv[1:] == ["--version"]:
    print("bymyself.ai Server 0.1.0")
    sys.exit(0)

if sys.argv[1:2] == ["connect"]:
    del sys.argv[1]
    from connect import main
else:
    from app import main

sys.exit(main())
