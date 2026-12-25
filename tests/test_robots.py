"""Policy checks for site/public/robots.txt.

AI search/citation bots may crawl so they can find and cite pages.
AI training crawlers and the other named agents stay disallowed.
"""
import pathlib
import unittest
from urllib.robotparser import RobotFileParser

ROOT = pathlib.Path(__file__).resolve().parent.parent
ROBOTS = ROOT / "site" / "public" / "robots.txt"

SEARCH_BOTS = ("OAI-SearchBot", "PerplexityBot", "Claude-SearchBot")
BLOCKED = (
    "GPTBot",
    "ChatGPT-User",
    "Google-Extended",
    "Google-CloudVertexBot",
    "CCBot",
    "anthropic-ai",
    "ClaudeBot",
    "Claude-Web",
    "Claude-User",
    "Bytespider",
    "meta-externalagent",
    "meta-externalfetcher",
    "Applebot-Extended",
    "Diffbot",
    "ImagesiftBot",
    "cohere-ai",
    "Perplexity-User",
    "Amazonbot",
)


def parse_groups(text):
    """Return a list of {agents, allow, disallow} groups from a robots.txt body."""
    groups = []
    agents, allow, disallow = [], [], []

    def flush():
        nonlocal agents, allow, disallow
        if agents or allow or disallow:
            groups.append({"agents": agents, "allow": allow, "disallow": disallow})
        agents, allow, disallow = [], [], []

    for raw in text.splitlines():
        line = raw.split("#", 1)[0].strip()
        if not line:
            continue
        if ":" not in line:
            continue
        key, value = line.split(":", 1)
        key, value = key.strip().lower(), value.strip()
        if key == "user-agent":
            if allow or disallow:
                flush()
            agents.append(value)
        elif key == "allow":
            allow.append(value)
        elif key == "disallow":
            disallow.append(value)
        elif key in {"sitemap", "crawl-delay"}:
            flush()
    flush()
    return groups


def rules_for(groups, agent):
    """Most specific matching group, falling back to User-agent: *."""
    named = [g for g in groups if any(a.lower() == agent.lower() for a in g["agents"])]
    if named:
        return named[0]
    star = [g for g in groups if any(a == "*" for a in g["agents"])]
    return star[0] if star else None


class RobotsPolicyTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.text = ROBOTS.read_text()
        cls.groups = parse_groups(cls.text)
        cls.parser = RobotFileParser()
        cls.parser.parse(cls.text.splitlines())

    def test_search_citation_bots_are_allowed(self):
        for agent in SEARCH_BOTS:
            with self.subTest(agent=agent):
                rules = rules_for(self.groups, agent)
                self.assertIsNotNone(rules, f"{agent} has no matching robots.txt group")
                self.assertIn("/", rules["allow"], f"{agent} is missing Allow: /")
                self.assertNotIn("/", rules["disallow"], f"{agent} is still Disallow: /")
                self.assertTrue(
                    self.parser.can_fetch(agent, "https://usedglass.ca/"),
                    f"{agent} cannot fetch /",
                )

    def test_training_and_other_named_crawlers_stay_blocked(self):
        for agent in BLOCKED:
            with self.subTest(agent=agent):
                rules = rules_for(self.groups, agent)
                self.assertIsNotNone(rules, f"{agent} was dropped from robots.txt")
                self.assertIn("/", rules["disallow"], f"{agent} is no longer Disallow: /")
                self.assertFalse(
                    self.parser.can_fetch(agent, "https://usedglass.ca/"),
                    f"{agent} can fetch /",
                )

    def test_search_bots_are_not_in_the_disallow_group(self):
        blocked_agents = {
            agent
            for group in self.groups
            if "/" in group["disallow"]
            for agent in group["agents"]
        }
        for agent in SEARCH_BOTS:
            self.assertNotIn(agent, blocked_agents)

    def test_default_allow_and_sitemap_are_unchanged(self):
        star = rules_for(self.groups, "*")
        self.assertIsNotNone(star)
        self.assertIn("/", star["allow"])
        self.assertIn("Sitemap: https://usedglass.ca/sitemap.xml", self.text)
        self.assertTrue(self.parser.can_fetch("Googlebot", "https://usedglass.ca/"))
        self.assertTrue(self.parser.can_fetch("Bingbot", "https://usedglass.ca/"))
