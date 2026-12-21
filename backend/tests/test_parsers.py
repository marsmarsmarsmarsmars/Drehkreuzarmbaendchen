"""Unit-Tests für die Import-Parser (CSV, XML, JSON) und deutsche
Datumsformate aus ``app.main`` – ohne Datenbank- und HTTP-Kontext."""

import json
from datetime import date

import pytest
from fastapi import HTTPException

from app.main import (
    _parse_csv_rows,
    _parse_german_date,
    _parse_json_rows,
    _parse_xml_rows,
)


# ---------------------------------------------------------------------------
# _parse_german_date
# ---------------------------------------------------------------------------

def test_parse_german_date_iso():
    assert _parse_german_date("1990-01-31") == date(1990, 1, 31)


def test_parse_german_date_deutsch():
    assert _parse_german_date("31.01.1990") == date(1990, 1, 31)


def test_parse_german_date_zweistellig():
    assert _parse_german_date("05.03.90") == date(1990, 3, 5)


def test_parse_german_date_leer_und_ungueltig():
    assert _parse_german_date("") is None
    assert _parse_german_date(None) is None
    assert _parse_german_date("kein-datums") is None


# ---------------------------------------------------------------------------
# _parse_csv_rows
# ---------------------------------------------------------------------------

def test_parse_csv_semicolon_legacy_dlrg():
    content = (
        "personen-id;vorname;nachname;geb.-datum\n"
        "123;Max;Mustermann;31.01.1990\n"
    )
    header, rows, fieldnames = _parse_csv_rows(content)
    assert fieldnames == ["personen-id", "vorname", "nachname", "geb.-datum"]
    assert header == {
        "personen-id": "uid",
        "vorname": "given_name",
        "nachname": "surname",
        "geb.-datum": "birthdate",
    }
    assert rows == [
        {
            "personen-id": "123",
            "vorname": "Max",
            "nachname": "Mustermann",
            "geb.-datum": "31.01.1990",
        }
    ]


def test_parse_csv_comma():
    content = "uid,dlrg-account,email\n456,erika,e@beispiel.org\n"
    header, rows, fieldnames = _parse_csv_rows(content)
    assert fieldnames == ["uid", "dlrg-account", "email"]
    assert header == {"uid": "uid", "dlrg-account": "username", "email": "email"}
    # Zeilen bleiben unter den Original-Spaltennamen
    assert rows[0] == {"uid": "456", "dlrg-account": "erika", "email": "e@beispiel.org"}


# ---------------------------------------------------------------------------
# _parse_xml_rows (DLRG „personenTable“-Format)
# ---------------------------------------------------------------------------

def test_parse_xml_tabledata():
    content = (
        "<tabledata>"
        "  <fields>"
        "    <field>personen-id</field>"
        "    <field>vorname</field>"
        "    <field>nachname</field>"
        "  </fields>"
        "  <data>"
        "    <row>"
        "      <column-1>789</column-1>"
        "      <column-2>Max</column-2>"
        "      <column-3>Mustermann</column-3>"
        "    </row>"
        "  </data>"
        "</tabledata>"
    )
    header, rows, fieldnames = _parse_xml_rows(content)
    assert fieldnames == ["personen-id", "vorname", "nachname"]
    assert header["personen-id"] == "uid"
    assert rows == [
        {"personen-id": "789", "vorname": "Max", "nachname": "Mustermann"}
    ]


def test_parse_xml_ungueltig():
    with pytest.raises(HTTPException) as excinfo:
        _parse_xml_rows("gar kein xml")
    assert excinfo.value.status_code == 400


def test_parse_xml_fehlende_struktur():
    with pytest.raises(HTTPException) as excinfo:
        _parse_xml_rows("<root><foo/></root>")
    assert excinfo.value.status_code == 400


# ---------------------------------------------------------------------------
# _parse_json_rows
# ---------------------------------------------------------------------------

def test_parse_json_column_keys():
    doc = {
        "fields": ["personen-id", "vorname"],
        "data": [{"column-1": "1", "column-2": "Max"}],
    }
    header, rows, fieldnames = _parse_json_rows(json.dumps(doc))
    assert fieldnames == ["personen-id", "vorname"]
    assert header["personen-id"] == "uid"
    assert rows == [{"personen-id": "1", "vorname": "Max"}]


def test_parse_json_list_rows():
    doc = {"fields": ["vorname", "nachname"], "data": [["Max", "Mustermann"]]}
    _header, rows, fieldnames = _parse_json_rows(json.dumps(doc))
    assert fieldnames == ["vorname", "nachname"]
    assert rows == [{"vorname": "Max", "nachname": "Mustermann"}]


def test_parse_json_tabledata_wrapper():
    doc = {"tabledata": {"fields": ["uid"], "data": [["42"]]}}
    _header, rows, _fieldnames = _parse_json_rows(json.dumps(doc))
    assert rows == [{"uid": "42"}]


def test_parse_json_ungueltig():
    with pytest.raises(HTTPException) as excinfo:
        _parse_json_rows("definitiv kein json")
    assert excinfo.value.status_code == 400
