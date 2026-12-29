import { test } from "node:test";
import assert from "node:assert/strict";
import { operatorStations } from "./operator-stations";

const [white, blacktail, powder] = operatorStations;
test("White Pass matches the snow report date and ignores adjacent forecasts", () => {
  const html = "Tuesday, December 29, 2026 | Snow Report Notes. Snow Report Updated Tuesday 12/29, 5:07 am by White Pass Ski Area New Snow 12 Hours 1-2″ New Snow 24 Hours 2″ Base Depth 86″ Forecast Updated Tuesday 12/29, 2:30 pm by NOAA/NWS";
  assert.deepEqual(white.parse(html),{minIn:86,maxIn:86,observedAt:"2026-12-29T13:07:00.000Z",label:"Base depth"});
  for (const bad of ["White Pass Ski Area", "Tuesday", "5:07 am", "86″", "2026"]) {
    assert.equal(white.parse(html.replace(bad, "other")),null);
  }
  assert.equal(white.parse(html.replace("12/29","12/28")),null);
  assert.equal(white.parse(html + " Base Depth 20″"),null);
});

test("Blacktail keeps the summit label and requires a matching day, zone and lift identity", () => {
  const json = JSON.stringify({success:true,conditions:{mountainStatus:"Open", baseDepth:"25",
    reportDate:"2026-12-29",lastUpdated:"2026-12-29 05:27 AM MST"},lifts:[{name:"Thunderhead"},{name:"Olympic"}]});
  assert.deepEqual(blacktail.parse(json),{minIn:25,maxIn:25,observedAt:"2026-12-29T12:27:00.000Z",label:"Summit"});
  for (const [a,b] of [["2026-12-29","2026-12-28"],["MST","MDT"],["25","0"],["Olympic","Other"],["Open","Closed"]]) {
    assert.equal(blacktail.parse(json.replace(a,b)),null);
  }
  assert.equal(blacktail.parse("{"),null);
});

test("Powder Mountain checks the displayed base against the dated low station in both units", () => {
  const currentSnow = {id:"919",name:"Base",altitudeLevel:"LOW",lastModified:"2026-12-28T08:27:00.000-07:00",
    snowTotalDepth:{value:76.2, unit:"CENTIMETER",countryValue:30,countryUnit:"INCH"}};
  const payload = [0,1,2,{children:[0,[0,1,2,{initialData:{conditions:{currentSnow}}}]]}];
  const script = "<script>self.__next_f.push(" + JSON.stringify([1,"6:"+JSON.stringify(payload)]) + ")</script>";
  const html = '<html><head><title>Current Conditions | Snow &amp; Terrain Reports | Powder Mountain</title><link rel="canonical" href="https://powdermountain.com/conditions"/></head><body>Base Depth 30 " Season Total 91 "' + script + '</body></html>';
  assert.deepEqual(powder.parse(html),{minIn:30,maxIn:30,observedAt:"2026-12-28T15:27:00.000Z",label:"Base"});
  for (const [from,to] of [["919","999"],["LOW","HIGH"],["76.2","42.1"],["Depth 30","Depth 31"],["lastModified","forecastTime"]]) {
    assert.equal(powder.parse(html.replace(from,to)),null);
  }
  assert.equal(powder.parse(html.replace(script,script+script)),null);
});
