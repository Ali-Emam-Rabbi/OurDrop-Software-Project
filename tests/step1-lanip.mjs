import { rankInterfaces } from "../OurDrop-Software-Project-65/ourdrop-app/server/server.mjs";
import { check } from "./helpers.mjs";
const nets={
 "Wi-Fi":[{family:"IPv4",internal:false,address:"192.168.0.50"}],
 "Ethernet":[{family:"IPv4",internal:false,address:"192.168.0.20"}],
 "VMware Network Adapter VMnet8":[{family:"IPv4",internal:false,address:"192.168.137.1"}],
 "vEthernet (WSL)":[{family:"IPv4",internal:false,address:"172.20.0.1"}],
 "Ethernet 2":[{family:"IPv4",internal:false,address:"169.254.9.9"}],
 "Loopback":[{family:"IPv4",internal:true,address:"127.0.0.1"}]};
const r=rankInterfaces(nets);
check("ethernet first", r[0].ip==="192.168.0.20", JSON.stringify(r));
check("wifi second", r[1].ip==="192.168.0.50");
check("virtual+apipa excluded", r.length===2);
const wifiOnly=rankInterfaces({"Wi-Fi":nets["Wi-Fi"]});
check("wifi-only still works", wifiOnly[0].ip==="192.168.0.50");
