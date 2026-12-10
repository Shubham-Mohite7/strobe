module std_Mux4to1(
  input wire D0,
  input wire D1,
  input wire D2,
  input wire D3,
  input wire S0,
  input wire S1,
  output wire Y
);
  wire notS0;
  wire notS1;
  wire term0;
  wire term1;
  wire term2;
  wire term3;

  assign notS0 = ~S0;
  assign notS1 = ~S1;
  assign term0 = D0 & notS1 & notS0;
  assign term1 = D1 & notS1 & S0;
  assign term2 = D2 & S1 & notS0;
  assign term3 = D3 & S1 & S0;
  assign Y = term0 | term1 | term2 | term3;
endmodule
